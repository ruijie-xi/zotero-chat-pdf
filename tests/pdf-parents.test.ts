import { webcrypto } from "node:crypto";
import { resolveDocument } from "../src/modules/document-access";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSession } from "../src/modules/chat-session";
import { executeTool, getToolMetadata, toolResultSourceIds, type ToolExecutionContext } from "../src/modules/tools";
import { renderLibraryPreview } from "../src/modules/library-change-preview";
import { listLibraryChanges } from "../src/modules/library-changes";
import { openPdfRenderer } from "../src/modules/pdf-renderer";
import { getPdfFileRevision } from "../src/modules/pdf-text";

vi.mock("../src/modules/pdf-renderer", () => ({ openPdfRenderer: vi.fn() }));
vi.mock("../src/modules/pdf-text", () => ({ getPdfFileRevision: vi.fn() }));
const records = new Map<string, Item>(), disk = new Map<string, Uint8Array>();
const DOI = "10.1234/parent", title = "Stable finite elements for flow";
const fields = { itemType: "journalArticle", title, DOI, date: "2025", creators: [{ firstName: "", lastName: "Author", creatorType: "author" }] };
let counter: number, page: string, context: ToolExecutionContext, pdf: Item, disabled: string[], mode: string;
const translate = vi.fn();
const byId = (id: number) => [...records.values()].find(o => o.id === id)!;
class Item {
  id = ++counter; key = "ITEM" + String(this.id).padStart(4, "0"); libraryID = 1;
  deleted = false; parentKey: string | false = false; memberships: number[] = []; notes: number[] = [];
  constructor(public data: Record<string, any> = {}) {}
  isRegularItem() { return this.data.itemType === "journalArticle"; }
  isPDFAttachment() { return this.data.itemType === "attachment"; }
  isTopLevelItem() { return !this.parentKey; }
  getField(key: string) { return this.data[key] || ""; }
  fromJSON(value: any) { this.data = structuredClone(value); }
  toJSON() { return structuredClone(this.data); }
  getCollections() { return this.memberships; }
  setCollections(ids: number[]) { this.memberships = ids; }
  getAttachments() { return [...records.values()].filter(i => i.parentKey === this.key).map(i => i.id); }
  getNotes() { return this.notes; }
  getTags() { return []; }
  getRelations() { return {}; }
  async loadPrimaryData() {}
  async loadDataType() {}
  get parentItem() { return this.parentKey ? records.get(this.parentKey) : undefined; }
  set parentID(id: number) { this.parentKey = byId(id).key; }
  async save() {
    records.set(this.key, this);
    if (this.parentItem) {
      this.parentItem.memberships = [...new Set([...this.parentItem.memberships, ...this.memberships])];
      this.memberships = [];
    }
  }
}
const collection = (id: number) => ({ id, key: "COL0000" + id, name: "Collection " + id });
const setupSession = () => {
  const session = new ChatSession();
  session.addSource(pdf.key, "Original", undefined, 1);
  return { session, requestId: "turn-test", windowId: "panel-test", turnScope: session.resolveTurnScope([]),
    libraryAccess: { mode: "library" as const, libraryID: 1, items: [], collections: [] } };
};
const lookup = (identifier?: string) => executeTool("resolve_pdf_parent",
  { source_id: "1:" + pdf.key, ...(identifier ? { identifier } : {}) }, context);
const parse = (s: string) => JSON.parse(s.split("\n\n[Tool result metadata:")[0]);
const change = (args: Record<string, unknown>) => executeTool("change_zotero_library", args, context);
const resolve = async () => parse(await lookup()).action;

beforeEach(async () => {
  records.clear(); disk.clear(); counter = 0; disabled = []; mode = "library";
  pdf = new Item({ itemType: "attachment", title: "Original" });
  pdf.memberships = [1, 2]; await pdf.save();
  context = setupSession();
  page = title + "\nDOI: " + DOI;
  vi.mocked(openPdfRenderer).mockResolvedValue({ text: async () => ({ text: page }), close: async () => {} } as any);
  vi.mocked(getPdfFileRevision).mockResolvedValue({ path: "file.pdf", stamp: "v1" });
  vi.mocked(Zotero.Prefs.get).mockImplementation(k => (String(k).endsWith("agentLibraryEditMode") ? mode
    : String(k).endsWith("cacheDir") ? "/cache" : String(k).endsWith("disabledTools") ? JSON.stringify(disabled) : undefined) as never);
  Object.assign(Zotero.Libraries, { get: () => ({ editable: true }) });
  Object.assign(Zotero.Utilities, {
    generateObjectKey: () => "PARN" + String(++counter).padStart(4, "0"),
    cleanDOI: (s: string) => s.match(/10\.\d+\/\S+/)?.[0] || null,
    extractIdentifiers: (s: string) => [{ DOI: s }],
  });
  Object.assign(Zotero.Items, { get: byId, getAll: async () => [...records.values()],
    getByLibraryAndKey: (lib: number, key: string) => lib === 1 && records.get(key) });
  translate.mockReset().mockResolvedValue([{ ...fields, attachments: [{}], notes: ["bad"], relations: { k: "v" },
    key: "UNSAFE01", collections: ["COL00003"], parentItem: "PARENT00", deleted: true }]);
  Object.assign(Zotero, {
    Item, DB: { executeTransaction: vi.fn(async fn => fn()) },
    ItemTypes: { getID: () => 1 }, ItemFields: { getID: (field: string) => ["title", "DOI", "date"].includes(field) },
    Collections: { get: collection, getByLibraryAndKey: (_lib: number, key: string) => collection(Number(key.slice(-1))) },
    Translate: { Search: class {
      setIdentifier() {} setHandler() {} async getTranslators() { return [{}]; } setTranslator() {} translate = translate;
    } },
  });
  Object.assign(IOUtils, { exists: async (path: string) => disk.has(path), read: async (path: string) => disk.get(path),
    makeDirectory: async () => {}, write: async (path: string, bytes: Uint8Array) => disk.set(path, bytes) });
});

describe("scoped PDF parent workflow", () => {
  it("uses unsaved translation, an immutable candidate and conflict-safe receipts", async () => {
    const info = parse(await lookup());
    expect(translate).toHaveBeenCalledWith({ libraryID: false, saveAttachments: false });
    expect(info.metadata).toEqual(fields);
    expect(info.origin).toBe("Zotero.Translate.Search");
    expect(getToolMetadata("resolve_pdf_parent")).toMatchObject({ network: true, readOnly: true });
    expect(toolResultSourceIds("resolve_pdf_parent", { source_id: "1:" + pdf.key }, context)).toEqual(["1:" + pdf.key]);
    const source = context.session.getSources()[0];
    const preview = parse(await change({ mode: "preview", actions: [info.action] }));
    expect(records.size).toBe(1);
    const review = renderLibraryPreview(document, (await listLibraryChanges())[0]);
    expect(review.textContent).toContain(title);
    expect(review.textContent).toContain("Author");
    expect(review.textContent).toContain("Collection 2");
    const change_id = preview.change_id;
    const receipt = parse(await change({ change_id }));
    expect(receipt.status).toBe("applied");
    expect(source).toMatchObject({ parentKey: pdf.parentKey, title });
    expect(source).toBe(context.session.getSources()[0]);
    const parent = pdf.parentItem!;
    expect(parent.data).toEqual(fields);
    expect(parent.memberships).toEqual([1, 2]);
    expect(parse(await change({ change_id }))).toEqual(receipt);
    expect(records.size).toBe(2);
    parent.data.date = "updated";
    expect(await change({ change_id, mode: "undo" })).toContain("Conflict");
    parent.data.date = fields.date;
    parent.notes = [pdf.id];
    expect(await change({ change_id, mode: "undo" })).toContain("Conflict");
    expect(parent.deleted).toBe(false);
    parent.notes = [];
    expect(parse(await change({ change_id, mode: "undo" })).status).toBe("undone");
    expect(pdf.memberships).toEqual([1, 2]);
    expect(pdf.parentKey).toBe(false);
    expect(parent.deleted).toBe(true);
    expect(source.parentKey).toBeUndefined();
    expect(source.title).toBe("Original");
  });

  it("reuses an exact local match offline and preserves its original collections on undo", async () => {
    const existing = new Item({ ...fields, DOI: DOI.toUpperCase() });
    existing.memberships = [3]; await existing.save();
    const action = await resolve();
    expect(action).toMatchObject({ action: "attach_pdf_to_parent", parent_item_key: existing.key });
    expect(translate).not.toHaveBeenCalled();
    expect(await change({ actions: [{ ...action, parent_item_key: "BADKEY01" }] })).toContain("exact action");
    const receipt = parse(await change({ actions: [action] }));
    expect(existing.memberships).toEqual([3, 1, 2]);
    expect(parse(await change({ mode: "undo", change_id: receipt.change_id })).status).toBe("undone");
    expect(existing.memberships).toEqual([3]);
    expect(existing.deleted).toBe(false);
  });

  it("rejects ambiguous identifiers, citation-only pages, competing versions and inconsistent translator results", async () => {
    const header = page;
    page += " 10.2345/cited";
    expect(parse(await lookup()).status).toBe("ambiguous");
    page = "Title\nReferences\n" + DOI;
    expect(parse(await lookup()).status).toBe("missing_identifier");
    expect(translate).not.toHaveBeenCalled();
    page = header;
    translate.mockResolvedValueOnce([{ ...fields, DOI: "10.1111/wrong" }]);
    expect(parse(await lookup()).status).toBe("identifier_mismatch");
    await new Item({ ...fields, DOI: "10.1111/version" }).save();
    expect(parse(await lookup()).status).toBe("possible_duplicate");
    await new Item(fields).save(); await new Item(fields).save();
    expect(parse(await lookup()).status).toBe("ambiguous");
  });

  it("requires a trusted review for uncertain title matches even in whole-library mode", async () => {
    page = "Different title " + DOI;
    const action = await resolve();
    expect(await change({ actions: [action] })).toContain("not approved");
    expect(records.size).toBe(1);
  });

  it("checks exact source, session, candidate, tool switch and file revision again", async () => {
    const action = await resolve();
    const { change_id } = parse(await change({ mode: "preview", actions: [action] }));
    context.turnScope.clear();
    expect(await lookup()).toContain("scope");
    expect(await change({ change_id })).toContain("scope");
    context.turnScope.add("1:" + pdf.key);
    const original = context;
    context = setupSession();
    expect(await change({ actions: [action] })).toContain("Unknown candidate");
    expect(await change({ change_id })).toContain("this session");
    context = original;
    disabled = ["resolve_pdf_parent"];
    expect(await change({ change_id })).toContain("disabled");
    disabled = [];
    vi.mocked(getPdfFileRevision).mockResolvedValue({ path: "file.pdf", stamp: "changed" });
    expect(await change({ change_id })).toContain("file changed");
    expect(records.size).toBe(1);
  });

  it("rechecks both the target and the duplicate set after approval", async () => {
    const action = await resolve();
    expect(await change({ actions: [action, action] })).toContain("Repeated");
    mode = "ask"; context.libraryAccess!.mode = "ask";
    context.approveLibraryChanges = async () => { await new Item(fields).save(); return true; };
    expect(await change({ actions: [action] })).toContain("matches changed");
    expect(pdf.parentKey).toBe(false);
    pdf.parentKey = "PAR00001";
    expect(await lookup()).toContain("standalone");
  });

  it("limits automatic association to the selected items or authorized collections", async () => {
    const existing = new Item(fields); existing.memberships = [1]; await existing.save();
    const action = await resolve();
    mode = "selected";
    context.libraryAccess = { mode: "selected", libraryID: 1, items: [pdf.key], collections: [] };
    expect(await change({ actions: [action] })).toContain("scope");
    mode = "collection";
    context.libraryAccess = { mode: "collection", libraryID: 1, items: [], collections: ["COL00001"] };
    expect(await change({ actions: [action] })).toContain("scope");
    mode = "readonly";
    expect(await change({ actions: [action] })).toContain("disabled");
    expect(pdf.parentKey).toBe(false);
  });

  it("aborts pending native translations without a candidate or library change", async () => {
    const abort = new AbortController(); context.signal = abort.signal;
    translate.mockImplementationOnce(async () => { abort.abort(); return [fields]; });
    await expect(lookup()).rejects.toMatchObject({ name: "AbortError" });
    expect(records.size).toBe(1);
  });
});

describe("MCP direct source access", () => {
  function external(allowUnverified: boolean) {
    Object.defineProperty(window.crypto, "subtle", { configurable: true, value: webcrypto.subtle });
    context.session = new ChatSession();
    context.turnScope = new Set();
    context.external = { access: context.libraryAccess!, principal: "test-client", pinned: new Set(), assertCurrent() {},
      client: { id: "test-client", name: "client", digest: "", access: context.libraryAccess!, allowUnverified, disabled: [] } };
    Object.assign(Zotero.Libraries, { getAll: () => [{ libraryID: 1 }] });
  }
  it("reuses the temporary source for candidate binding, preauthorizes only the explicit title exception and undoes", async () => {
    external(false);
    page = "Unconfirmed title\nDOI: " + DOI;
    const result = parse(await executeTool("resolve_pdf_parent", { pdf_key: pdf.key }, context));
    expect(result.status).toBe("candidate");
    const id = "1:" + pdf.key;
    const source = context.session.getSource(id);
    expect(context.turnScope.has(id)).toBe(true);
    expect(parse(await executeTool("list_sources", {}, context)).sources[0]).toMatchObject({ source_id: id, pinned: false });
    await resolveDocument(id, context);
    expect(context.session.getSource(id)).toBe(source);
    const preview = parse(await change({ mode: "preview", actions: [result.action] }));
    expect(preview).toMatchObject({ can_apply: false, review_required: true, reason: "Title not verified on PDF page 1" });
    expect(preview.review_items).toHaveLength(1);
    context.external!.client!.allowUnverified = true;
    expect(parse(await change({ mode: "apply", change_id: preview.change_id })).status).toBe("applied");
    expect(pdf.parentItem).toBeDefined();
    expect(parse(await change({ mode: "undo", change_id: preview.change_id })).status).toBe("undone");
    expect(pdf.parentItem).toBeUndefined();
  });
  it("rejects conflicting aliases, wrong libraries, ambiguity and native reads outside the turn", async () => {
    context.turnScope.clear();
    expect(await lookup()).toContain("outside");
    external(true);
    expect(await executeTool("get_document_status", { source_id: "1:"+pdf.key, key: "other" }, context)).toContain("Conflicting");
    await expect(resolveDocument("2:"+pdf.key, context)).rejects.toThrow("Unknown");
    const parent = new Item(fields); await parent.save(); pdf.parentKey = parent.key;
    expect(await resolveDocument(parent.key, context)).toBe("1:"+pdf.key);
    const second = new Item({ itemType: "attachment" }); second.parentKey = parent.key; await second.save();
    await expect(resolveDocument(parent.key, context)).rejects.toThrow("1:"+pdf.key+", 1:"+second.key);
    pdf.deleted = true;
    await expect(resolveDocument("1:"+pdf.key, context)).rejects.toThrow("trashed");
  });
});
