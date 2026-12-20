import type { AgentContext, StoredResult } from "./agent-context";
import type { ToolOutputPolicy } from "./tool-output";
import { getPref } from "../utils/prefs";

export function mcpByteLimit() {
  const value = Number(getPref("mcpTextBytes"));
  return Number.isSafeInteger(value) && value >= 1024 ? value : 8192;
}

/** Cover JSON string escaping and reserve space for the standard MCP text block and response envelope. */
export function fitsExternalText(text: string, bytes?: number): boolean {
  if (!bytes) return true;
  return text.length <= bytes && new TextEncoder().encode(JSON.stringify(text)).length + 128 <= bytes;
}

export function withinBudget(text: string, policy: ToolOutputPolicy): boolean {
  return fitsExternalText(text, policy.bytes) && policy.count(text) <= policy.single;
}

/** A continuation always addresses the stored root, including after repeated reads. */
export function externalPage(memory: AgentContext, id: string, start: number, length: number, allowed: Set<string>, policy: ToolOutputPolicy) {
  const record = memory.data.results.find(r => r.id === id);
  if (!record) throw new Error("Unknown result ID in this session.");
  const size = Math.min(length, policy.bytes || 8192, policy.single * 8);
  const summary = receipt(record);
  const format = (end: number) => JSON.stringify({
    result_id: id, start, end, total_chars: record.content.length, next_start: end < record.content.length ? end : null,
    ...summary, text: record.content.slice(start, end),
  });
  const page = memory.readResultPage(id, start, size, allowed, content => {
    const body = content.slice(content.indexOf("\n") + 1);
    return withinBudget(format(start + body.length), policy);
  });
  let end = page.end;
  if (end < record.content.length && end - start < length) {
    const body = record.content.slice(start, end);
    // Prefer whole page objects, then original paragraph / line boundaries.
    for (const boundary of ['},{"pdf_page":', "\\n\\n", "\n\n", "\\n", "\n"]) {
      const at = body.lastIndexOf(boundary);
      if (at > body.length / 3) {
        const candidate = start + at + (boundary.startsWith("}") ? 1 : boundary.length);
        if (withinBudget(format(candidate), policy)) end = candidate;
        break;
      }
    }
  }
  memory.markResultRange(id, start, end);
  return format(end);
}

function receipt(record: StoredResult) {
  if (record.toolName !== "change_zotero_library") return {};
  try {
    const { change_id, status, can_apply, review_required } = JSON.parse(record.content);
    if (typeof change_id === "string" && change_id.length <= 180) return { change_id, status, can_apply, review_required };
  } catch { /* Error text is preserved in the exact range. */ }
  return {};
}
