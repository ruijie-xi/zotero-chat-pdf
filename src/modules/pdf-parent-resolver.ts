import { throwIfAborted } from "../utils/abort";
import { contextFingerprint } from "./agent-context";
import type { SourceItem } from "./chat-session";
import { frontPageIdentifiers, identifierKey, parseParentInput, recordIdentifiers, type PaperIdentifier } from "./pdf-identifiers";
import { getPdfFileRevision } from "./pdf-text";
import { openPdfRenderer } from "./pdf-renderer";
import { isToolEnabled } from "./tool-settings";

export type Bibliography = Record<string, any> & { itemType: string; title: string };
export interface ParentCandidate {
  identifier: PaperIdentifier;
  metadata: Bibliography;
  fileRevision: string;
  existingKey?: string;
  reviewReason?: string;
  uniqueIdentifier?: boolean;
}
const pending = new WeakMap<SourceItem, Map<string, ParentCandidate>>();

export function parentCandidate(source: SourceItem, id?: string): ParentCandidate {
  const candidate = id && pending.get(source)?.get(id);
  if (!candidate) throw new Error("Unknown candidate for this PDF. Run resolve_pdf_parent in this session.");
  return candidate;
}

export function normalizedTitle(text: string): string {
  return text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function standalonePdf(item: Zotero.Item): void {
  if (!item?.isPDFAttachment?.() || item.deleted || item.parentKey || item.parentID || !item.isTopLevelItem()) {
    throw new Error("Expected a standalone PDF outside the trash. Never reparent a child attachment.");
  }
}

export async function pdfRevision(item: Zotero.Item): Promise<string> {
  return contextFingerprint((await getPdfFileRevision(item)).stamp);
}

async function firstPage(path: string, signal?: AbortSignal): Promise<string> {
  const renderer = await openPdfRenderer(path, signal);
  try { return (await renderer.text(1)).text; }
  finally { await renderer.close(); }
}

// A translator may return attachments, notes, IDs or collection hints. Only
// bibliographic data passes through an unsaved Zotero item to the preview.
export function normalizeBibliography(raw: Record<string, any>): Bibliography {
  if (!raw || typeof raw.itemType !== "string" || !Zotero.ItemTypes.getID(raw.itemType)
    || ["attachment", "note", "annotation"].includes(raw.itemType)) throw new Error("Lookup returned an invalid item type.");
  const fields: Record<string, any> = { itemType: raw.itemType };
  for (const [field, value] of Object.entries(raw)) {
    if (typeof value === "string" && Zotero.ItemFields.getID(field)) fields[field] = value;
  }
  if (Array.isArray(raw.creators)) fields.creators = raw.creators.map((c: any) => c.name
    ? { creatorType: c.creatorType, name: c.name }
    : { creatorType: c.creatorType, firstName: c.firstName || "", lastName: c.lastName || "" });
  const item = new Zotero.Item();
  item.fromJSON(fields);
  if (!item.isRegularItem() || !String(item.getField("title") || "").trim()) throw new Error("No bibliographic title from Zotero.");
  return bibliography(item);
}

export function bibliography(item: Zotero.Item): Bibliography {
  const json = item.toJSON() as Record<string, any>;
  const data: Record<string, any> = { itemType: json.itemType, title: json.title, creators: json.creators || [] };
  for (const [field, value] of Object.entries(json)) {
    if (typeof value === "string" && Zotero.ItemFields.getID(field)) data[field] = value;
  }
  return data as Bibliography;
}

async function nativeLookup(id: PaperIdentifier, signal?: AbortSignal): Promise<Bibliography[]> {
  const search = new (Zotero as any).Translate.Search();
  search.setIdentifier({ [id.type]: id.value });
  // No modal translator selection or implicit first result on ambiguous data.
  let ambiguous = false;
  search.setHandler("select", (_obj: unknown, items: object, choose: (items: object | false) => void) => {
    ambiguous = Object.keys(items).length !== 1;
    choose(ambiguous ? false : items);
  });
  const lookup = async () => {
    const translators = await search.getTranslators();
    throwIfAborted(signal);
    if (!translators.length) throw new Error("No Zotero translator is installed for this identifier.");
    search.setTranslator(translators);
    const records = await search.translate({ libraryID: false, saveAttachments: false });
    if (ambiguous) throw new Error("Multiple translator matches. Provide a more specific identifier.");
    return records.map(normalizeBibliography);
  };
  // Native translators have no common AbortSignal API. Discard late data.
  return new Promise((resolve, reject) => {
    const abort = () => reject(Object.assign(new Error("Lookup cancelled."), { name: "AbortError" }));
    const timer = setTimeout(() => reject(new Error("Zotero lookup timed out.")), 45000);
    signal?.addEventListener("abort", abort, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
    lookup().then(value => { cleanup(); resolve(value); }, err => { cleanup(); reject(err); });
  });
}

export interface LocalRecord { item: Zotero.Item; ids: string[]; title: string }
export async function localRecords(libraryID: number): Promise<LocalRecord[]> {
  const records = await Zotero.Items.getAll(libraryID, true, false);
  const hasPMID = !!Zotero.ItemFields.getID("PMID");
  const hasArchiveID = !!Zotero.ItemFields.getID("archiveID");
  return records.filter(item => item.libraryID === libraryID && item.isRegularItem() && !item.deleted).map(item => {
    const field = (key: string) => String(item.getField(key) || "");
    const identifiers = recordIdentifiers({ DOI: field("DOI"), ISBN: field("ISBN"), extra: field("extra"),
      PMID: hasPMID ? field("PMID") : "", archiveID: hasArchiveID ? field("archiveID") : "",
      repository: hasArchiveID ? field("repository") : "",
      url: field("url"), archive: field("archive"), archiveLocation: field("archiveLocation") });
    return { item, ids: identifiers.map(identifierKey), title: normalizedTitle(field("title")) };
  });
}

export function findParentMatches(records: LocalRecord[], identifier: PaperIdentifier, metadata?: Bibliography) {
  const keys = new Set([identifierKey(identifier), ...recordIdentifiers(metadata || {}).map(identifierKey)]);
  const title = normalizedTitle(metadata?.title || "");
  return records.filter(r => r.ids.some(key => keys.has(key)) || (title && r.title === title));
}

export async function resolvePdfParent(source: SourceItem, pdf: Zotero.Item, input: string | undefined,
  assertCurrent: () => void, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const check = () => {
    throwIfAborted(signal);
    assertCurrent();
    if (!isToolEnabled("resolve_pdf_parent")) throw new Error("PDF parent lookup was disabled.");
    if (source.libraryID !== pdf.libraryID || source.key !== pdf.key) throw new Error("Use a library-qualified PDF source.");
    standalonePdf(pdf);
  };
  check();
  const file = await getPdfFileRevision(pdf);
  let page = "";
  try { page = await firstPage(file.path, signal); }
  catch (err: any) {
    if (err?.name === "AbortError" || !input) throw err;
    // A supplied identifier still allows reviewed lookup for unreadable text.
  }
  check();
  const onPage = frontPageIdentifiers(page);
  const ids = input ? await parseParentInput(input, signal) : onPage;
  check();
  const result = { source_id: source.id, identifiers: ids, page_identifiers: onPage };
  if (ids.length !== 1) return { ...result, status: ids.length ? "ambiguous" : "missing_identifier",
    next: "Inspect page 1, verify the title and authors, or search by title with web_search. Retry with one verified identifier." };
  const identifier = ids[0];
  const records = await localRecords(pdf.libraryID);
  check();
  const exact = findParentMatches(records, identifier);
  let matches = exact;
  let metadata: Bibliography;
  if (exact.length === 1) metadata = bibliography(exact[0].item);
  else if (!exact.length) {
    const found = await nativeLookup(identifier, signal);
    check();
    if (found.length !== 1) return { ...result, status: found.length ? "ambiguous" : "not_found", matches: found };
    metadata = found[0];
    const returned = recordIdentifiers(metadata).filter(id => id.type === identifier.type);
    if (returned.length && !returned.some(id => identifierKey(id) === identifierKey(identifier))) {
      return { ...result, status: "identifier_mismatch", metadata };
    }
    matches = findParentMatches(records, identifier, metadata);
  } else {
    return { ...result, status: "ambiguous", matches: exact.map(r => ({ key: r.item.key, title: r.item.getField("title") })) };
  }
  if (matches.length && !exact.length) {
    return { ...result, status: "possible_duplicate", metadata,
      matches: matches.map(r => ({ key: r.item.key, title: r.item.getField("title"), identifiers: r.ids })),
      next: "Verify authors, year and version. No automatic merge for same-title or alternate-identifier matches." };
  }
  const title = normalizedTitle(metadata.title);
  const header = normalizedTitle(page).slice(0, 1800);
  const titleMatch = title.length >= 8 && header.includes(title);
  const hasID = onPage.some(id => identifierKey(id) === identifierKey(identifier));
  const reviewReason = !titleMatch ? "Title not verified on PDF page 1"
    : !hasID || onPage.length !== 1 ? "Missing or competing identifiers on PDF page 1"
    : !exact.length && !recordIdentifiers(metadata).some(id => identifierKey(id) === identifierKey(identifier))
      ? "Translator did not return the requested identifier" : undefined;
  const fileRevision = await pdfRevision(pdf);
  check();
  if (fileRevision !== contextFingerprint(file.stamp)) throw new Error("PDF changed during lookup. Resolve again.");
  const identifiers = recordIdentifiers(metadata).filter(id => id.type === identifier.type);
  const uniqueIdentifier = onPage.length === 1 && hasID && identifiers.length > 0 &&
    identifiers.every(id => identifierKey(id) === identifierKey(identifier));
  const candidate: ParentCandidate = { identifier, metadata, fileRevision, existingKey: exact[0]?.item.key, reviewReason, uniqueIdentifier };
  const id = crypto.randomUUID?.() ?? Zotero.Utilities.randomString(32);
  const cache = pending.get(source) || new Map<string, ParentCandidate>();
  cache.set(id, candidate);
  pending.set(source, cache);
  return { ...result, status: "candidate", origin: candidate.existingKey ? "library" : "Zotero.Translate.Search",
    metadata, review_reason: reviewReason, action: {
      action: candidate.existingKey ? "attach_pdf_to_parent" : "create_pdf_parent",
      library_id: pdf.libraryID, attachment_key: pdf.key, candidate_id: id, parent_item_key: candidate.existingKey,
    } };
}
