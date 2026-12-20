import { requestLibraryApproval } from "./library-approval";
import { createAbortController } from "./panel-state";
import type { LibraryChangeSet } from "./library-changes";
import type { ToolExecutionContext } from "./tools";

interface Review { status: string; undo: boolean; reason?: string; expires_at?: number }
const reviews = new Map<string, Review>();
export function reviewStatus(id: string) { return reviews.get(id); }

/** Keep the trusted panel interaction alive without holding an MCP request open. */
export function queueReview(plan: LibraryChangeSet, context: ToolExecutionContext, undo: boolean,
  commit: (signal: AbortSignal) => Promise<void>): Review {
  const current = reviews.get(plan.id);
  if (current?.status === "pending_review" || current?.status === "applying") return current;
  const win = Zotero.getMainWindow();
  const root = win?.document.querySelector("#chatpdf-root") as HTMLElement | null;
  if (!root?.querySelector("#chatpdf-messages")) {
    return { status: "review_unavailable", reason: "Open the ChatPDF panel in Zotero, then apply this change_id.", undo };
  }
  const { signal, controller } = createAbortController(win);
  const abort = () => controller.abort();
  const lifetime = context.reviewSignal;
  if (!lifetime || lifetime.aborted || context.signal?.aborted) throw new Error("MCP session closed.");
  const ttl = 10 * 60 * 1000;
  const entry: Review = { status: "pending_review", undo, expires_at: Date.now() + ttl };
  reviews.set(plan.id, entry);
  lifetime.addEventListener("abort", abort, { once: true });
  context.signal?.addEventListener("abort", abort, { once: true });
  win.addEventListener("unload", abort, { once: true });
  const timer = win.setTimeout(abort, ttl);
  const client = context.external?.client?.name || "MCP";
  void requestLibraryApproval(root, plan, signal, undo, client).then(async accepted => {
    if (!accepted || signal.aborted || Date.now() >= entry.expires_at!) {
      entry.status = Date.now() >= entry.expires_at! ? "expired" : signal.aborted ? "cancelled" : "rejected";
      return;
    }
    entry.status = "applying";
    await commit(signal);
    reviews.delete(plan.id);
  }).catch(() => {
    entry.status = signal.aborted ? "cancelled" : "review_failed";
    entry.reason = "Check the persisted receipt and target revisions before requesting another review.";
  }).finally(() => {
    win.clearTimeout(timer);
    win.removeEventListener("unload", abort);
    lifetime.removeEventListener("abort", abort);
    context.signal?.removeEventListener("abort", abort);
    if (reviews.get(plan.id) === entry) win.setTimeout(() => {
      if (reviews.get(plan.id) === entry) reviews.delete(plan.id);
    }, ttl);
  });
  return entry;
}
