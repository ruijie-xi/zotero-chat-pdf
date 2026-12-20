import { getPref } from "../utils/prefs";
import { loadTokenizer } from "./token-accounting";
import type { AgentContext, StoredResult } from "./agent-context";

export interface ToolOutputPolicy { bytes?: number; single: number; batch: number; count: (text: string) => number; }

/** Explicit local BPE delivery limits, shared by native and external tool callers. */
export async function toolOutputPolicy(inputBudget = Infinity, count?: (text: string) => number): Promise<ToolOutputPolicy> {
  const limit = (value: unknown, fallback: number) => Number.isSafeInteger(value) && Number(value) >= 512 ? Number(value) : fallback;
  const single = Math.max(128, Math.min(limit(getPref("toolResultTokenLimit"), 8000), Math.floor(inputBudget * 0.1)));
  const batch = Math.max(128, Math.min(limit(getPref("toolBatchTokenLimit"), 16000), Math.floor(inputBudget * 0.2)));
  const tokenizer = count ? undefined : await loadTokenizer();
  return { single: Math.min(single, batch), batch, count: count || (text => tokenizer!.encode(text, { add_special_tokens: false }).ids.length) };
}

export function resultReference(result: StoredResult): string {
  const parent = result.parentRange;
  return `[Stored tool result: result_id=${parent?.id || result.id}, ${parent ? "stored_page_chars" : "total_chars"}=${result.content.length}. Tool ${result.toolName} executed once; inspect the stored outcome, do not repeat an action. Body not delivered here. Use read_tool_result(result_id="${parent?.id || result.id}", start=${parent?.start || 0}) and follow next_start. No cumulative reading limit.]`;
}

/** Store first, then deliver an exact page. A page of a page always refers to the original result. */
export function deliverToolResult(memory: AgentContext, result: StoredResult, policy: ToolOutputPolicy, limit = policy.single,
  fits: (text: string) => boolean = () => true, suffix = "") {
  const accepts = (text: string) => policy.count(text + suffix) <= limit && fits(text + suffix);
  if (accepts(result.content)) return { text: result.content + suffix, complete: true, range: result.parentRange };
  const root = result.parentRange ? memory.data.results.find(item => item.id === result.parentRange!.id)! : result;
  const start = result.parentRange?.start || 0;
  const length = result.parentRange ? result.parentRange.end - start : root.content.length;
  try {
    const page = memory.readResultPage(root.id, start, Math.max(1, Math.min(length, limit * 8)), new Set(root.sourceIds), accepts);
    return { text: page.content + suffix, complete: false, range: { id: root.id, start: page.start, end: page.end } };
  } catch (error) {
    const reference = resultReference(result);
    if (!accepts(reference)) throw error;
    return { text: reference + suffix, complete: false, range: undefined };
  }
}
