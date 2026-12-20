import type { ToolExecutionContext } from "./tools";
import { addZoteroItemToSession, getItemByKey, isImageAttachment } from "./zotero-items";
import { parseSourceId } from "./source-identity";
import { throwIfAborted } from "../utils/abort";

export const sourceTools = new Set(["get_document_status", "locate_pdf_content", "read_pdf_text", "read_pdf_page",
  "inspect_pdf_page", "read_image", "list_images", "resolve_pdf_parent"]);

export function sourceArgument(args: Record<string, unknown>): string {
  const values = [args.source_id, args.key, args.pdf_key].filter(value => value !== undefined);
  if (!values.length || typeof values[0] !== "string" || !values[0].trim()) throw new Error("Provide source_id (libraryID:attachmentKey) or key.");
  if (values.some(value => value !== values[0])) throw new Error("Conflicting source_id, key or pdf_key.");
  return values[0].trim();
}

/** Only a transport-created external context can resolve a document outside native mentions. */
export async function resolveDocument(identifier: string, context: ToolExecutionContext, images = false) {
  const external = context.external;
  if (!external) return identifier;
  external.assertCurrent();
  const { libraryID, key } = parseSourceId(identifier);
  const item = getItemByKey(key, libraryID);
  if (!item || item.deleted || item.parentItem?.deleted || (item as any).isInTrash?.()) throw new Error("Unknown, trashed or ambiguous source. Supply libraryID:attachmentKey.");
  const candidates = (item.isRegularItem?.() ? item.getAttachments().map(id => Zotero.Items.get(id)) : [item])
    .filter(child => child && !child.deleted && !(child as any).isInTrash?.() && child.libraryID === item.libraryID
      && (child.isPDFAttachment?.() || (images && isImageAttachment(child))));
  if (!candidates.length) throw new Error("No readable attachment for this source.");
  if (candidates.length > 1) throw new Error("Choose an exact source_id from " + candidates.map(child => child.libraryID + ":" + child.key).join(", "));
  const attachment = candidates[0];
  const id = attachment.libraryID + ":" + attachment.key;
  if (!context.session.getSource(id)) {
    const added = await addZoteroItemToSession(attachment, context.session);
    if (added.sourceKey !== id) throw new Error(added.message);
  }
  throwIfAborted(context.signal);
  external.assertCurrent();
  context.turnScope.add(id);
  context.resolvedSourceId = id;
  return id;
}

export function checkDocument(id: string) {
  const { libraryID, key } = parseSourceId(id);
  const item = getItemByKey(key, libraryID);
  if (!item || item.deleted || (item as any).isInTrash?.() || item.parentItem?.deleted) throw new Error("Source removed or unavailable.");
}
