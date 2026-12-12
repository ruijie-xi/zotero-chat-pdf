import type { ChatSession, SourceItem } from "./chat-session";
import type { Change, LibraryAccess, LibraryAction, LibraryChangeSet, Snapshot } from "./library-changes";
import type { ToolExecutionContext } from "./tools";
import { identifierKey, recordIdentifiers } from "./pdf-identifiers";
import { bibliography, findParentMatches, localRecords, normalizedTitle, parentCandidate, pdfRevision,
  standalonePdf, type LocalRecord, type ParentCandidate } from "./pdf-parent-resolver";

export interface Binding extends ParentCandidate {
  targetKey: string;
  originalCollections: string[];
  parentCollections: string[];
  sessionID: string;
}

export const binding = (change: Change): Binding | undefined => change.after?.data.pdfParent;

const item = (lib: number, key: string) => Zotero.Items.getByLibraryAndKey(lib, key);
const collections = (obj: Zotero.Item) => obj.getCollections().map(id => Zotero.Collections.get(id).key).sort();
const keys = (ids: number[]) => ids.map(id => Zotero.Items.get(id).key).sort();

function parentState(parent: Zotero.Item) {
  if (!parent.isRegularItem() || parent.deleted) throw new Error("Parent is unavailable or in the trash.");
  return {
    metadata: bibliography(parent), collections: collections(parent),
    attachments: keys(parent.getAttachments(true)), notes: keys(parent.getNotes(true)),
    tags: parent.getTags(), relations: parent.getRelations(),
  };
}

// Treat both objects and the implicit collection transfer as a single change.
// Dates and sync counters aren't bibliographic changes. Include trashed children.
export function pdfState(pdf: Zotero.Item, spec: Binding): Snapshot {
  if (!pdf.isPDFAttachment() || pdf.deleted) throw new Error("The PDF is unavailable or in the trash.");
  const parent = item(pdf.libraryID, spec.targetKey);
  return { kind: "item", key: pdf.key, libraryID: pdf.libraryID, title: String(pdf.getField("title") || pdf.key),
    data: { pdfParent: spec, parentKey: pdf.parentKey || null, memberships: collections(pdf),
      parent: parent ? parentState(parent) : null } };
}

function scopedSource(session: ChatSession, scope: Set<string>, lib: number, key: string): SourceItem {
  const source = session.getSource(key, lib);
  if (!source || source.libraryID !== lib || source.key !== key || !scope.has(source.id)) {
    throw new Error("PDF is outside this turn's source scope. Add the exact attachment first.");
  }
  return source;
}

export function assertParentScope(plan: LibraryChangeSet, context: ToolExecutionContext, undo: boolean) {
  for (const change of plan.changes) {
    const spec = binding(change);
    if (!spec) continue;
    const target = change.after!;
    scopedSource(context.session, context.turnScope, target.libraryID, target.key);
    if (!undo && spec.sessionID !== context.session.id) throw new Error("Resolve PDF parents in this session.");
  }
}

export function allowedParentChange(change: Change, access: LibraryAccess, undo: boolean): boolean {
  const spec = binding(change)!;
  if (access.mode === "selected") {
    // Zotero reports the selected attachment's top-level parent after linking.
    return access.items.includes(undo ? spec.targetKey : change.after!.key)
      && (!spec.existingKey || access.items.includes(spec.existingKey));
  }
  const allowed = (key: string) => access.collections.includes(key);
  return spec.originalCollections.some(allowed) && spec.originalCollections.every(allowed)
    && (!spec.existingKey || spec.parentCollections.some(allowed));
}

export function planPdfParents(actions: LibraryAction[], context: ToolExecutionContext): Change[] {
  const used = new Set<string>();
  return actions.map(action => {
    const lib = action.library_id, key = action.attachment_key || "";
    if (!["create_pdf_parent", "attach_pdf_to_parent"].includes(action.action)) {
      throw new Error("Batch PDF parent actions together, separately from other library edits.");
    }
    const library = Zotero.Libraries.get(lib);
    if (!library || !library.editable) throw new Error("The PDF library is read-only.");
    const source = scopedSource(context.session, context.turnScope, lib, key);
    const candidate = parentCandidate(source, action.candidate_id);
    const existing = candidate.existingKey;
    if ((action.action === "attach_pdf_to_parent") !== !!existing || action.parent_item_key !== existing) {
      throw new Error("Use the exact action and parent returned by resolve_pdf_parent.");
    }
    const pdf = item(lib, key);
    if (!pdf) throw new Error("Missing PDF attachment.");
    standalonePdf(pdf);
    const targetKey = existing || Zotero.Utilities.generateObjectKey();
    const parent = item(lib, targetKey);
    if (existing ? !parent || JSON.stringify(bibliography(parent)) !== JSON.stringify(candidate.metadata) : !!parent) {
      throw new Error("Parent changed since lookup. Resolve again.");
    }
    const spec: Binding = { ...candidate, targetKey, sessionID: context.session.id,
      originalCollections: collections(pdf), parentCollections: parent ? collections(parent) : [] };
    const before = pdfState(pdf, spec);
    const parentAfter = before.data.parent || { metadata: candidate.metadata, attachments: [], notes: [], tags: [], relations: {} };
    const after: Snapshot = { ...before, data: { pdfParent: spec, parentKey: targetKey, memberships: [],
      parent: { ...parentAfter, collections: [...new Set([...spec.originalCollections, ...spec.parentCollections])].sort(),
        attachments: [...parentAfter.attachments, key].sort() } } };
    const tokens = [key, targetKey, identifierKey(spec.identifier), normalizedTitle(spec.metadata.title),
      ...recordIdentifiers(spec.metadata).map(identifierKey)];
    for (const token of new Set(tokens)) {
      const qualified = lib + ":" + token;
      if (used.has(qualified)) throw new Error("Repeated PDF or paper in one batch. Resolve duplicate versions separately.");
      used.add(qualified);
    }
    return { before, after };
  });
}

export async function checkPdfParents(changes: Change[], undo: boolean) {
  const libraries = new Map<number, LocalRecord[]>();
  for (const change of changes) {
    const spec = binding(change);
    if (!spec) continue;
    const { libraryID, key } = change.after!;
    const pdf = item(libraryID, key);
    if (!pdf || await pdfRevision(pdf) !== spec.fileRevision) throw new Error("PDF file changed. Resolve again.");
    for (const k of [...spec.originalCollections, ...spec.parentCollections]) {
      const collection = Zotero.Collections.getByLibraryAndKey(libraryID, k);
      if (!collection || collection.deleted) throw new Error("Collection no longer available.");
    }
    if (undo) continue;
    standalonePdf(pdf);
    if (!libraries.has(libraryID)) libraries.set(libraryID, await localRecords(libraryID));
    const matches = findParentMatches(libraries.get(libraryID)!, spec.identifier, spec.existingKey ? undefined : spec.metadata);
    if (spec.existingKey ? matches.length !== 1 || matches[0].item.key !== spec.existingKey : matches.length) {
      throw new Error("Library matches changed. Resolve PDF parents again.");
    }
  }
}

export async function writePdfParent(target: Snapshot): Promise<void> {
  const spec: Binding = target.data.pdfParent;
  const lib = target.libraryID, pdf = item(lib, target.key);
  if (!pdf) throw new Error("Missing PDF attachment.");
  let parent = item(lib, spec.targetKey);
  if (target.data.parentKey) {
    standalonePdf(pdf);
    if (!spec.existingKey) {
      if (parent) throw new Error("Parent key already in use.");
      parent = new Zotero.Item();
      parent.libraryID = lib;
      parent.key = spec.targetKey;
      await parent.loadPrimaryData(false, false);
      parent.fromJSON(JSON.parse(JSON.stringify(spec.metadata)));
      if (!parent.isRegularItem()) throw new Error("Invalid bibliographic parent.");
      await parent.save();
    }
    if (!parent || !parent.isRegularItem() || parent.deleted || parent.libraryID !== lib) throw new Error("Invalid target parent.");
    // Zotero's Item.save transfers the standalone PDF's collections to the parent.
    pdf.parentID = parent.id;
    await pdf.save();
    return;
  }
  if (!parent || pdf.parentKey !== spec.targetKey) throw new Error("The attachment parent changed.");
  const ids = (list: string[]) => list.map(k => {
    const collection = Zotero.Collections.getByLibraryAndKey(lib, k);
    if (!collection || collection.deleted) throw new Error("Collection no longer available.");
    return collection.id;
  });
  pdf.parentKey = false;
  pdf.setCollections(ids(spec.originalCollections));
  await pdf.save();
  if (spec.existingKey) {
    parent.setCollections(ids(spec.parentCollections));
  } else {
    // Never erase a parent recursively. Detach first and verify the DB-backed
    // child list again before moving only the new, empty record to the trash.
    await (parent as any).loadDataType("childItems", true);
    if (parent.getAttachments(true).length || parent.getNotes(true).length) throw new Error("Parent has other children.");
    parent.deleted = true;
  }
  await parent.save();
}

export function refreshParentSources(session: ChatSession, plan: LibraryChangeSet): boolean {
  let changed = false;
  for (const change of plan.changes) {
    if (!binding(change)) continue;
    const { key, libraryID } = change.after!;
    const source = session.getSource(key, libraryID);
    if (source?.libraryID !== libraryID) continue;
    const pdf = item(libraryID, key);
    if (!pdf) continue;
    source.parentKey = pdf.parentKey || undefined;
    source.title = String((pdf.parentItem || pdf).getField("title") || key);
    changed = true;
  }
  return changed;
}
