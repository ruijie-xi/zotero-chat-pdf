import { fitsExternalText } from "./mcp-delivery";
import type { ToolExecutionContext } from "./tools";
import { toolOutputPolicy } from "./tool-output";
import { throwIfAborted } from "../utils/abort";

export interface SearchSnapshot {
  id: string;
  tool: string;
  query: string;
  heading: string;
  records: { brief: string; full: string }[];
  /** Discovery pages actually delivered, not a claim that full records were read. */
  deliveredRanges?: [number, number][];
}

/** Query identity is exact, not a hash. Page size/detail can change without changing the result set. */
function queryKey(args: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(args).filter(([key]) => !["cursor", "page_size", "max_results", "detail"].includes(key)).sort(([a], [b]) => a.localeCompare(b))));
}

export async function pageSearchRecords(tool: string, args: Record<string, unknown>, context: ToolExecutionContext,
  build: () => Promise<{ heading: string; records: SearchSnapshot["records"] }>): Promise<string> {
  const memory = context.session.ensureAgentContext([]);
  const policy = context.outputPolicy || await toolOutputPolicy();
  const snapshots = memory.data.searchSnapshots ||= [];
  let snapshot: SearchSnapshot | undefined, start = 0;
  const query = queryKey(args);
  if (args.cursor !== undefined) {
    let cursor;
    try { cursor = JSON.parse(String(args.cursor)); } catch { throw new Error("Invalid search cursor."); }
    snapshot = snapshots.find(value => value.id === cursor?.snapshot && value.tool === tool && value.query === query);
    start = cursor?.index;
    if (!snapshot || !Number.isSafeInteger(start) || start < 0 || start >= snapshot.records.length) throw new Error("Search cursor is unavailable or belongs to another query/session. Restart this search without cursor.");
  } else {
    const value = await build();
    throwIfAborted(context.signal);
    const previous = snapshots.findLast(saved => saved.tool === tool && saved.query === query);
    snapshot = previous && previous.heading === value.heading && JSON.stringify(previous.records) === JSON.stringify(value.records)
      ? previous : { id: `${context.session.id}:search-${snapshots.length + 1}`, tool, query, ...value };
    if (snapshot !== previous) snapshots.push(snapshot);
  }
  throwIfAborted(context.signal);
  const detail = args.detail === "full" ? "full" : "brief";
  const size = Number(args.page_size ?? args.max_results ?? (context.external ? 10 : 20));
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("page_size must be a positive integer.");
  const rows: string[] = [];
  let end = start;
  const render = () => {
    const total = snapshot!.records.length;
    const cursor = end < total ? JSON.stringify({ snapshot: snapshot!.id, index: end }) : null;
    if (context.external) return JSON.stringify({ total_results: total,
      ...(!total && tool === "search_zotero_library" && (args.match_mode && args.match_mode !== "broad" || args.search_field && args.search_field !== "all")
        ? { hint: "Try match_mode=broad and search_field=all." } : {}),
      start, end, returned: rows.length, remaining: total - end,
      page_cursor: total ? JSON.stringify({ snapshot: snapshot!.id, index: start }) : null, next_cursor: cursor, detail, complete: end === total,
      items: rows.map(row => { try { return JSON.parse(row); } catch { return row; } }) });
    return JSON.stringify({ snapshot_id: snapshot!.id, total_results: total, returned: rows.length, start, end, remaining: total - end,
      page_cursor: total ? JSON.stringify({ snapshot: snapshot!.id, index: start }) : null,
      next_cursor: cursor, detail, complete: end === total, token_limit: policy.single, count_method: "local-bpe-estimate" }) + "\n" +
      `${snapshot!.heading} (${rows.length === total ? `${total} total` : `${rows.length} of ${total} returned`}):\n` +
      `Metadata detail: ${detail}${detail === "brief" ? " (long fields omitted; full records remain available)" : ""}. ` +
      "Continue with the same tool/query and next_cursor. Use page_cursor with detail=full for this page's full records, or inspect selected items directly. Served search excerpts do not establish full-text reading.\n\n" + rows.join("\n\n");
  };
  // Leave explicit space for the shared executor's metadata and transport envelope.
  const fits = () => {
    const value = render();
    return fitsExternalText(value, policy.bytes)
      && policy.count(value) <= policy.single - (context.external ? 0 : 160);
  };
  while (end < snapshot.records.length && rows.length < size) {
    rows.push(snapshot.records[end][detail]); end++;
    if (fits()) continue;
    rows.pop(); end--;
    if (rows.length) break;
    // An indivisible record is still included by reference; its entire text is recoverable.
    const content = snapshot.records[end][detail];
    const stored = memory.data.results.find(record => record.toolName === tool && record.content === content && !record.sourceIds.length)
      || memory.storeResult(content, tool, [], context.external ? context.session.id + ":" : "");
    if (context.external) rows.push(JSON.stringify({ result_id: stored.id, total_chars: stored.content.length, next_start: 0 }));
    else rows.push(`[Record ${end + 1} exceeds this page budget; result_id=${stored.id}, total_chars=${stored.content.length}. Read its exact text with read_tool_result(result_id="${stored.id}", start=0), following next_start.]`);
    end++;
    if (!fits()) throw new Error("Search page metadata cannot fit the configured tool budget. Increase the tool result limit.");
    break;
  }
  return render();
}
