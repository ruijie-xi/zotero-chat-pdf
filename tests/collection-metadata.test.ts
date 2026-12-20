import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSession } from "../src/modules/chat-session";
import { executeTool } from "../src/modules/tools";

const abstract = "Complete abstract line.\n".repeat(4000) + "EXACT ABSTRACT END";
let items: any[], children: ReturnType<typeof vi.fn>;
const context = () => ({ session: new ChatSession(), turnScope: new Set<string>(), requestId: "r", windowId: "w" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Zotero.Prefs.get).mockReturnValue(undefined);
  items = Array.from({ length: 44 }, (_, i) => ({
    id: i + 1, key: `ITEM${String(i + 1).padStart(4, "0")}`, libraryID: 1, parentItem: null,
    isRegularItem: () => true, isPDFAttachment: () => false,
    getField: (field: string) => ({ title: `Paper ${i + 1}`, date: "2026", itemType: "journalArticle", abstractNote: i === 0 ? abstract : "" })[field] || "",
    getAttachments: () => [], getCreators: () => [{ firstName: "A", lastName: "Researcher" }],
    getCollections: () => [10], getTags: () => [{ tag: "IGA" }],
  }));
  children = vi.fn(() => items);
  const collection = { id: 10, key: "COL00001", libraryID: 1, name: "Inbox", getChildItems: children };
  vi.mocked(Zotero.Libraries.getAll).mockReturnValue([{ libraryID: 1 }] as any);
  vi.mocked(Zotero.Items.getByLibraryAndKey).mockImplementation((libraryID, key) => libraryID === 1 ? items.find(item => item.key === key) : null);
  Object.assign(Zotero, { Collections: {
    get: () => collection,
    getByLibraryAndKey: (libraryID: number, key: string) => libraryID === 1 && key === collection.key ? collection : null,
  } });
});

describe("explicit collection metadata detail", () => {
  it("finds just standalone PDFs for parent lookup without changing the session", async () => {
    const pdf = { ...items[0], key: "PDF00001", isRegularItem: () => false, isPDFAttachment: () => true };
    items.push(pdf, { ...pdf, key: "PDF00002", parentItem: items[0] }, { ...pdf, key: "PDF00003", deleted: true });
    const ctx = context();
    const output = await executeTool("list_collection_items", { collection_key: "COL00001", library_id: 1, standalone_pdfs_only: true }, ctx);
    expect(output).toContain("pdf_key: PDF00001");
    expect(output).toContain("standalone_pdf: yes");
    expect(output).not.toMatch(/PDF00002|PDF00003|ITEM0001/);
    expect(ctx.session.getSources()).toEqual([]);
  });

  it("searches full abstracts before formatting brief output and reads full details from the same snapshot", async () => {
    Object.assign(Zotero.Items, { getAll: vi.fn(async () => items) });
    const ctx = context();
    const page = await executeTool("search_zotero_library", { query: "EXACT ABSTRACT END" }, ctx);
    const metadata = JSON.parse(page.split("\n")[0]);
    // Initials such as "A" must not match longer search terms in reverse.
    expect(metadata.total_results).toBe(1);
    expect(page).toContain("abstract_excerpt:");
    expect(page).toContain("EXACT ABSTRACT END");
    expect(page.length).toBeLessThan(8000);
    const full = await executeTool("search_zotero_library", { query: "EXACT ABSTRACT END", cursor: metadata.page_cursor, detail: "full" }, ctx);
    expect(full).toContain("read_tool_result");
    expect(ctx.session.getAgentContext()!.data.results[0].content).toContain(abstract);
    expect(Zotero.Items.getAll).toHaveBeenCalledTimes(1);
  });
  it("returns every item across brief pages and makes omitted abstracts discoverable", async () => {
    const ctx = context(), keys: string[] = [];
    let cursor: string | undefined, output = "", firstReads = 0;
    do {
      const page = await executeTool("list_collection_items", { collection_key: "COL00001", library_id: 1, ...(cursor ? { cursor } : {}) }, ctx);
      const metadata = JSON.parse(page.split("\n")[0]);
      firstReads ||= children.mock.calls.length;
      expect(metadata.total_results).toBe(44);
      expect(metadata.returned).toBeLessThanOrEqual(20);
      keys.push(...Array.from(page.matchAll(/key: (ITEM\d+)/g), match => match[1]));
      cursor = metadata.next_cursor || undefined; output += page;
    } while (cursor);
    expect(keys).toEqual(items.map(item => item.key));
    expect(children).toHaveBeenCalledTimes(firstReads);
    expect(output).toContain("Metadata detail: brief");
    expect(output).toContain("detail=full");
    expect(output).toContain("abstract_available: yes");
    expect(output).toContain("abstract_available: no");
    expect(output).not.toContain("Complete abstract line");
    expect(output).not.toContain("tags: IGA");
    expect(output).toContain("creators: A Researcher");
  });

  it("returns complete multiline abstracts on request and preserves individual item retrieval", async () => {
    const ctx = context();
    const full = await executeTool("list_collection_items", { collection_key: "COL00001", library_id: 1, detail: "full" }, ctx);
    expect(JSON.parse(full.split("\n")[0]).total_results).toBe(44);
    expect(full).toContain("read_tool_result");
    expect(ctx.session.getAgentContext()!.data.results[0].content).toContain(`abstract: ${abstract}`);
    expect(full).toContain("Metadata detail: full");
    const selected = await executeTool("get_zotero_item", { key: items[0].key, library_id: 1, detail: "summary" }, context());
    expect(selected).toContain(`abstract: ${abstract}`);
  });

  it("limits items only when requested and rejects an unknown detail before reading the collection", async () => {
    const invalid = await executeTool("list_collection_items", { collection_key: "COL00001", detail: "summary" }, context());
    expect(invalid).toContain("unsupported value");
    expect(children).not.toHaveBeenCalled();
    const ctx = context();
    const limited = await executeTool("list_collection_items", { collection_key: "COL00001", detail: "full", max_results: 1 }, ctx);
    expect(limited).toContain("1 of 44 returned");
    expect(ctx.session.getAgentContext()!.data.results[0].content).toContain(abstract);
    expect(limited).not.toContain("key: ITEM0002");
  });
});
