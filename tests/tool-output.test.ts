import { externalPage } from "../src/modules/mcp-delivery";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentContext } from "../src/modules/agent-context";
import { deliverToolResult, toolOutputPolicy } from "../src/modules/tool-output";
import { pageSearchRecords } from "../src/modules/search-pagination";
import { ChatSession } from "../src/modules/chat-session";
import { matchesLibraryQuery, libraryQueryScore, matchesSearch, searchExcerpt } from "../src/modules/library-search";
import { collectPdfSearchPassages, textMatches } from "../src/modules/pdf-search-results";
import type { ZoteroItemSummary } from "../src/modules/zotero-items";

beforeEach(() => { vi.mocked(Zotero.Prefs.get).mockReturnValue(undefined); });
const context = () => ({ session: new ChatSession(), turnScope: new Set<string>(), requestId: "r", windowId: "w" });
const meta = (page: string) => JSON.parse(page.split("\n")[0]);

describe("bounded exact result delivery", () => {
  it("reassembles 1.33 million characters including Unicode exactly, with every page bounded", async () => {
    const policy = await toolOutputPolicy();
    const memory = AgentContext.create([], "", 0);
    const original = ("Exact evidence 😀 中文\n").repeat(66635);
    const stored = memory.storeResult(original, "read_pdf_text", ["1:PDF"]);
    const first = deliverToolResult(memory, stored, policy);
    expect(first.complete).toBe(false);
    let joined = "", start = 0, pages = 0;
    while (start < original.length) {
      const page = memory.readResultPage(stored.id, start, Number.MAX_SAFE_INTEGER, new Set(["1:PDF"]), text => policy.count(text) <= policy.single);
      expect(policy.count(page.content)).toBeLessThanOrEqual(8000);
      expect(page.end).toBeGreaterThan(start);
      joined += page.content.slice(page.content.indexOf("\n") + 1);
      memory.markResultRange(stored.id, page.start, page.end);
      start = page.end; pages++;
    }
    expect(pages).toBeGreaterThan(100);
    expect(joined).toBe(original);
    expect(stored.delivered).toBe(true);
    expect(stored.ranges).toEqual([[0, original.length]]);
    expect(() => memory.readResultPage(stored.id, 0, 10, new Set())).toThrow("outside");
  });

  it("preserves mutation status and links shortened rereads to their original result", async () => {
    const policy = await toolOutputPolicy();
    const memory = AgentContext.create([], "", 0);
    const root = memory.storeResult(JSON.stringify({ change_id: "change-1", status: "applied", changes: "x".repeat(30000) }), "change_zotero_library", []);
    root.mutating = true;
    const page = deliverToolResult(memory, root, policy);
    expect(page.text.split("\n")[0]).toContain('"status":"applied"');
    const child = memory.storeResult(page.text, "read_tool_result", []);
    child.parentRange = page.range;
    const smaller = deliverToolResult(memory, child, policy, 1000);
    expect(smaller.range?.id).toBe(root.id);
    expect(smaller.text).not.toContain(`result_id=${child.id}`);
    expect(policy.count(smaller.text)).toBeLessThanOrEqual(1000);
  });

  it("applies configured limits and reduces the batch and per-result limits for small windows", async () => {
    vi.mocked(Zotero.Prefs.get).mockImplementation(key => String(key).endsWith("toolResultTokenLimit") ? 1200 : String(key).endsWith("toolBatchTokenLimit") ? 2000 : undefined);
    expect(await toolOutputPolicy()).toMatchObject({ single: 1200, batch: 2000 });
    expect(await toolOutputPolicy(5000)).toMatchObject({ single: 500, batch: 1000 });
  });
});

describe("stable record pagination", () => {
  it("keeps exact continuation independently of generated checkpoint text and only advances delivered pages", async () => {
    const ctx = context();
    const build = async () => ({ heading: "Search", records: Array.from({ length: 60 }, (_, i) => ({ brief: `item ${i}`, full: `full ${i}` })) });
    const first = await pageSearchRecords("search", { query: "needle" }, ctx, build);
    const memory = ctx.session.getAgentContext()!;
    const snapshot = memory.data.searchSnapshots![0];
    const stored = memory.storeResult(first, "search", []);
    memory.markResultRange(stored.id, 0, 100);
    expect(snapshot.deliveredRanges).toBeUndefined();
    memory.markResultRange(stored.id, 100, first.length);
    expect(snapshot.deliveredRanges).toEqual([[0, 20]]);
    const third = await pageSearchRecords("search", { query: "needle", cursor: JSON.stringify({ snapshot: snapshot.id, index: 40 }) }, ctx, build);
    memory.markDelivered(memory.storeResult(third, "search", []).id);
    const restored = ChatSession.fromSavedSession(ctx.session.toSavedSession()).getAgentContext()!;
    const checkpoint = restored.checkpointContent("Model omitted the search cursor.");
    const record = JSON.parse(checkpoint.split("\n").find(line => line.startsWith('{"tool":"search"'))!);
    expect(record.query_arguments).toEqual({ query: "needle" });
    expect(JSON.parse(record.next_cursor)).toEqual({ snapshot: snapshot.id, index: 20 });
    expect(record.delivered_ranges).toEqual([[0, 20], [40, 60]]);
    const middle = await pageSearchRecords("search", { query: "needle", cursor: record.next_cursor }, ctx, build);
    memory.markDelivered(memory.storeResult(middle, "search", []).id);
    expect(memory.checkpointContent("Done")).not.toContain("incomplete search traversal");
  });

  it("delivers every record once across changed page sizes, compaction and restoration without rerunning search", async () => {
    let ctx = context();
    const build = vi.fn(async () => ({ heading: "Search", records: Array.from({ length: 1073 }, (_, i) => ({ brief: `key: ITEM${i}\nmatch: exact excerpt`, full: `key: ITEM${i}\nfull: complete abstract ${i}` })) }));
    let cursor: string | undefined;
    const keys: string[] = [];
    let pageNumber = 0;
    do {
      const page = await pageSearchRecords("search", { query: "energy", ...(cursor ? { cursor } : {}), page_size: pageNumber % 2 ? 13 : 20 }, ctx, build);
      expect((await toolOutputPolicy()).count(page)).toBeLessThan(8000);
      keys.push(...Array.from(page.matchAll(/key: (ITEM\d+)/g), match => match[1]));
      cursor = meta(page).next_cursor || undefined;
      if (pageNumber++ === 1) {
        const memory = ctx.session.getAgentContext()!;
        memory.append({ role: "system", content: "system" });
        memory.compact("Continue search", { role: "user", content: "energy" });
        ctx = { ...ctx, session: ChatSession.fromSavedSession(ctx.session.toSavedSession()) };
      }
    } while (cursor);
    expect(build).toHaveBeenCalledTimes(1);
    expect(keys).toEqual(Array.from({ length: 1073 }, (_, i) => `ITEM${i}`));
    expect(new Set(keys).size).toBe(1073);
  });

  it("rejects cross-query, cross-session and invalid offsets and keeps full outlier records recoverable", async () => {
    const ctx = context();
    const huge = "complete record 😀 ".repeat(10000);
    const build = vi.fn(async () => ({ heading: "Search", records: [{ brief: "tiny", full: huge }, { brief: "second", full: "second" }] }));
    const first = await pageSearchRecords("search", { query: "q", page_size: 1 }, ctx, build);
    const cursor = meta(first).next_cursor;
    await expect(pageSearchRecords("search", { query: "different", cursor }, ctx, build)).rejects.toThrow("another query/session");
    await expect(pageSearchRecords("search", { query: "q", cursor }, context(), build)).rejects.toThrow("another query/session");
    const head = JSON.stringify({ ...JSON.parse(cursor), index: 0 });
    const full = await pageSearchRecords("search", { query: "q", cursor: head, detail: "full" }, ctx, build);
    expect(full).toContain("read_tool_result");
    expect(meta(full).end).toBe(1);
    expect(ctx.session.getAgentContext()!.data.results[0].content).toBe(huge);
    expect(build).toHaveBeenCalledTimes(1);
    for (const index of [-1, 0.5, 2, 9999]) await expect(pageSearchRecords("search", { query: "q", cursor: JSON.stringify({ ...JSON.parse(cursor), index }) }, ctx, build)).rejects.toThrow();
  });
});

describe("search evidence and dense passages", () => {
  const paper = (title: string, abstractNote: string, creators = ["Mao Xi"]): ZoteroItemSummary => ({ key: title, title, abstractNote, creators, year: "2026", tags: [], collections: [], hasPdf: false });
  it("keeps the old broad candidate set and ranking, including abstract-only and partial matches", () => {
    const items = [paper("Primary", "conservative energy"), paper("energy", "other"), paper("Unrelated", "axis boundary", ["Other Author"]), paper("No hit", "unrelated", ["Nobody"])];
    for (const query of ["energy", "Mao Xi", "axis", "conservative energy"]) {
      const old = items.filter(item => matchesLibraryQuery(item, query)).sort((a, b) => libraryQueryScore(b, query) - libraryQueryScore(a, query));
      const current = items.filter(item => matchesSearch(item, query)).sort((a, b) => libraryQueryScore(b, query) - libraryQueryScore(a, query));
      expect(current).toEqual(old);
    }
    expect(matchesSearch(items[2], "Mao Xi", "author", "exact")).toBe(false);
    expect(matchesSearch(items[0], "Mao Xi", "author", "exact")).toBe(true);
    const original = "prefix ".repeat(100) + "conservative energy" + " suffix".repeat(100);
    const excerpt = searchExcerpt(original, "conservative energy");
    expect(original).toContain(excerpt);
    expect(excerpt).toContain("conservative energy");
  });

  it("bounds densely overlapping passages while preserving every literal occurrence and exact offsets", () => {
    for (const query of ["energy", "😀", "abcdefghijk"]) for (const size of [8, 20, 240]) {
      const original = (`prefix ${query} ${query} suffix\n`).repeat(300);
      const passages = textMatches(original, query, size);
      for (const passage of passages) {
        expect(passage.text).toBe(original.slice(passage.offset, passage.offset + passage.text.length));
        expect(passage.text.length).toBeLessThanOrEqual(Math.max(size, query.length) + 2);
      }
      const collected = collectPdfSearchPassages({ origin: "pdfjs", pages: [{ page: 1, text: original }] } as any, query, size);
      expect(collected.reduce((sum, hit) => sum + hit.match_count, 0)).toBe(600);
      for (let at = original.indexOf(query); at >= 0; at = original.indexOf(query, at + query.length)) {
        expect(passages.filter(p => p.offset <= at && p.offset + p.text.length >= at + query.length)).toHaveLength(1);
      }
    }
  });
});

describe("external byte budgets", () => {
  it("reconstructs quoted Unicode text with one scoped root and a parseable byte-bounded envelope", () => {
    const memory = AgentContext.create([], "", 0);
    const original = '中文😀 "text" \\ \\n\n\n'.repeat(800);
    const record = memory.storeResult(original, "read_pdf_text", ["1:PDF12345"], "unique:");
    const policy = { count: (s: string) => s.length, single: 2000, batch: 4000, bytes: 1024 };
    const next = (start: number, scope = new Set(["1:PDF12345"])) => externalPage(memory, record.id, start, 1000000, scope, policy);
    expect(() => next(0, new Set())).toThrow("scope");
    let text = "";
    for (;;) {
      const value = next(text.length);
      expect(new TextEncoder().encode(JSON.stringify({ content: [{ type: "text", text: value }], isError: false })).length).toBeLessThanOrEqual(1024);
      const result = JSON.parse(value);
      expect(result).toMatchObject({ start: text.length, result_id: record.id, total_chars: original.length });
      expect(result.text).not.toMatch(/[\uD800-\uDBFF]$/);
      text += result.text;
      if (result.next_start == null) break;
      expect(result.next_start).toBe(text.length);
    }
    expect(text).toBe(original);
    expect(memory.data.results).toHaveLength(1);
  });
  it("reuses a single snapshot and an oversized record reference", async () => {
    const ctx = { ...context(), external: {} as any, outputPolicy: { ...await toolOutputPolicy(), bytes: 1024 } };
    const records = Array.from({ length: 12 }, (_, id) => ({ brief: JSON.stringify({ id }), full: "超长".repeat(5000) }));
    const build = async () => ({ heading: "External", records });
    const search = async (args: object) => JSON.parse(await pageSearchRecords("search", { ...args }, ctx, build));
    const first = await search({});
    expect(first).toMatchObject({ returned: 10, total_results: 12, complete: false });
    expect((await search({ cursor: first.next_cursor })).items).toEqual([{id: 10}, {id: 11}]);
    const full = await search({ cursor: first.page_cursor, detail: "full" });
    expect((await search({ detail: "full" })).items).toEqual(full.items);
    expect(ctx.session.getAgentContext()!.data.results).toHaveLength(1);
    expect(ctx.session.getAgentContext()!.data.searchSnapshots).toHaveLength(1);
  });
  it("does not match a shorter word contained only in the query", () => {
    const item = { title: "MHD energy 方法", creators: ["Ana López-García"], tags: [], collections: [], doi: "10.55/example" } as unknown as ZoteroItemSummary;
    expect(matchesSearch(item, "pseudomhd")).toBe(false);
    expect(matchesSearch(item, "MHD")).toBe(true);
    expect(matchesSearch(item, "方法")).toBe(true);
    expect(matchesSearch(item, "López García", "author", "phrase")).toBe(true);
    expect(matchesSearch(item, "10.55/example", "identifier", "exact")).toBe(true);
  });
});
