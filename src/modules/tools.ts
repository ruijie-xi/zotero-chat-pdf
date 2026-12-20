import { sourceTools, resolveDocument, sourceArgument, checkDocument } from "./document-access";
import { clientAllows, type ExternalAccess } from "./mcp-policy";
import { ChatSession } from "./chat-session";
import { executeHistoryTool } from "./history-tools";
import { assertHistoryRefs, type HistoryRef } from "./history-query";
import { executeVisualTool } from "./visual-tools";
export { toolResultSourceIds } from "./tool-sources";
import { ImageInput, IMAGE_INPUT_HELP, listSourceImages, readSourceImage } from "./image-input";
import { getPref } from "../utils/prefs";
import { getToolDefinitions, getToolMetadata } from "./tool-registry";
import { validateToolArguments } from "./tool-validation";
export { getToolDefinitions, getToolMetadata } from "./tool-registry";
import { executeResearchTool } from "./research-tools";
import { executePluginSourceTool } from "./plugin-source";
import type { LibraryAccess, LibraryChangeSet } from "./library-changes";
import { inspectZoteroItem } from "./zotero-item-details";
import { refreshSourceChips } from "./source-chips";
import {
  DEFAULT_WEB_MAX_BYTES,
  HARD_WEB_MAX_BYTES,
  safeFetchText,
} from "./safe-web-client";
import {
  addZoteroItemToSession,
  getAllAnnotations,
  getAllCollections,
  getAllLibraryItems,
  getItemByKey,
  getSelectedZoteroItems,
  summarizeZoteroItem,
  summarizeZoteroAnnotation,
  ZoteroAnnotationSummary,
  ZoteroCollectionSummary,
  ZoteroItemSummary,
} from "./zotero-items";
import { toolOutputPolicy, type ToolOutputPolicy } from "./tool-output";
import { pageSearchRecords } from "./search-pagination";
import { fuzzyTextScore, libraryQueryScore, matchesSearch, searchExcerpt, searchFields } from "./library-search";

function positiveIntegerOrUndefined(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
  return Math.floor(numeric);
}

function limitResults<T>(items: T[], maxResults?: number): T[] {
  return maxResults === undefined ? items : items.slice(0, maxResults);
}

export interface ToolExecutionContext {
  external?: ExternalAccess;
  resolvedSourceId?: string;
  reviewSignal?: AbortSignal;
  outputPolicy?: ToolOutputPolicy;
  recordHistoryAccess?: (refs: HistoryRef[], sources: string[]) => void;
  callId?: string;
  deliverVisual?: (ref: import("./visual-model").VisualRef) => void;
  llmSettings?: import("./llm-client").LLMSettings;
  onPdfConversionUsage?: (event: import("./pdf-transcription").PdfConversionUsage) => void;
  imageInputRejected?: boolean;
  readStoredResult?: (id: string, start: number, length: number, allowed: Set<string>) => string;
  deliverImage?: (image: ImageInput) => void;
  session: ChatSession;
  signal?: AbortSignal;
  requestId: string;
  windowId: string;
  /** Mutable IDs allowed for this turn. Newly-added sources are appended here. */
  turnScope: Set<string>;
  libraryAccess?: LibraryAccess;
  approveLibraryChanges?: (plan: LibraryChangeSet, undo?: boolean) => Promise<boolean>;
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolExecutionContext,
): Promise<string> {
  const { session } = context;
  const startTime = Date.now();
  Zotero.debug(`[ChatPDF] executeTool: ${name} args=${JSON.stringify(args)}`);

  try {
    const definition = getToolDefinitions().find(tool => tool.function.name === name);
    if (!definition) throw new Error(`Tool "${name}" is disabled or unavailable.`);
    if (context.imageInputRejected && getToolMetadata(name).requiresImageInput) {
      throw new Error("The model endpoint rejected image inputs in this session. Use read_pdf_page Markdown with the configured visual helper, or read_pdf_text, metadata, notes and annotations instead.");
    }
    validateToolArguments(args, definition.function.parameters);
    if (context.external) {
      context.external.assertCurrent();
      if (!clientAllows(context.external.client, name) || (name === "read_pdf_page" && args.refresh && !clientAllows(context.external.client, "refresh"))) {
        throw new Error("This client's MCP access does not allow the requested operation.");
      }
    }
    if (sourceTools.has(name)) {
      const key = await resolveDocument(sourceArgument(args), context, name === "read_image" || name === "list_images");
      args = name === "resolve_pdf_parent" ? { ...args, source_id: key } : { ...args, key };
      if (context.external && ["inspect_pdf_page", "read_pdf_page"].includes(name) &&
          args.page === undefined && args.pages === undefined && args.count === undefined) args.count = 2;
    }
    let result: string;

    switch (name) {
      case "create_visual":
      case "read_visual":
      case "update_visual":
      case "inspect_visual":
        result = await executeVisualTool(name, args, context);
        break;
      case "read_tool_result": {
        const memory = session.getAgentContext();
        if (!memory) throw new Error("No stored results are available in this session.");
        const original = memory.data.results.find(result => result.id === args.result_id);
        if (context.external && original) {
          if (!getToolDefinitions().some(t => t.function.name === original.toolName) || !clientAllows(context.external.client, original.toolName)) throw new Error("The original tool is disabled.");
          original.sourceIds.forEach(checkDocument);
        }
        if (original?.historyRefs) await assertHistoryRefs(original.historyRefs, context.signal);
        const start = args.start === undefined ? 0 : Number(args.start);
        const requested = args.max_chars === undefined ? Number.MAX_SAFE_INTEGER : Number(args.max_chars);
        if (!Number.isSafeInteger(requested) || requested <= 0) throw new Error("max_chars must be a positive integer.");
        const allowed = new Set(session.getSources().filter(source => context.turnScope.has(source.id)).map(source => source.id));
        if (context.readStoredResult) return context.readStoredResult(String(args.result_id || ""), start, requested, allowed);
        const policy = context.outputPolicy || await toolOutputPolicy();
        return memory.readResultPage(String(args.result_id || ""), start, Math.min(requested, policy.single * 8), allowed,
          text => policy.count(text) <= policy.single).content;
      }
      case "list_images":
      case "read_image": {
        const key = String(args.key || "");
        const invalid = validateSourceKey(key, context, name);
        if (invalid) { result = invalid; break; }
        const source = session.getSource(key)!;
        if (name === "list_images") {
          const paths = await listSourceImages(source, context.signal);
          result = `Images for "${source.title}" [${source.id}]:\n${paths.length ? paths.join("\n") : "Use inspect_pdf_page for original PDF images, read_pdf_page for Markdown."}\n${IMAGE_INPUT_HELP}`;
        } else {
          if (!context.deliverImage) throw new Error("Image delivery is unavailable outside an active agent turn.");
          const image = await readSourceImage(source, typeof args.path === "string" ? args.path : undefined, context.signal);
          if (!session.getSource(source.id) || !context.turnScope.has(source.id)) throw new Error("Image source was removed during reading.");
          context.deliverImage(image);
          result = `Image attached for visual inspection: "${source.title}" [${source.id}], path=${image.path}, MIME=${image.mime}, ${image.byteLength} bytes. Image token usage is reported by the provider, not estimated from base64 length.`;
        }
        break;
      }
      case "list_sources":
        result = await executeListSources(context);
        break;
      case "search_zotero_library":
        result = await executeSearchZoteroLibrary(args, context);
        break;
      case "search_zotero_annotations":
        result = await executeSearchZoteroAnnotations(args, context);
        break;
      case "get_zotero_item":
        result = await executeGetZoteroItem(args, session, context.signal, !!context.external);
        break;
      case "list_zotero_collections":
        result = await executeListZoteroCollections(args, context);
        break;
      case "list_collection_items":
        result = await executeListCollectionItems(args, context);
        break;
      case "get_current_zotero_selection":
        result = await executeGetCurrentZoteroSelection(session, !!context.external);
        break;
      case "add_zotero_item_to_session":
        result = await executeAddZoteroItemToSession(args, context);
        break;
      case "web_search":
        result = await executeWebSearch(args, context.signal);
        break;
      case "web_fetch":
        result = await executeWebFetch(args, context.signal);
        break;
      default:
        result = await executeHistoryTool(name, args, context)
          ?? await executePluginSourceTool(name, args, context.signal)
          ?? await executeResearchTool(name, args, context) ?? `Unknown tool: ${name}`;
    }

    const durationMs = Date.now() - startTime;
    Zotero.debug(`[ChatPDF] executeTool: ${name} done in ${durationMs}ms, result=${result.length} chars`);
    if (context.external) return result;
    return `${result}\n\n[Tool result metadata: ${result.length} characters; no hidden truncation applied.]`;
  } catch (err: any) {
    if (context.signal?.aborted || err?.name === "AbortError") throw err;
    Zotero.debug(`[ChatPDF] executeTool: ${name} error: ${err.message}`);
    return `Error executing ${name}: ${err.message}`;
  }
}

function validateSourceKey(identifier: string, context: ToolExecutionContext, toolName: string): string | null {
  const source = context.session.getSource(identifier);
  if (!source || !context.turnScope.has(source.id)) {
    const validIds = context.session.getSources().filter((item) => context.turnScope.has(item.id)).map((item) => item.id);
    Zotero.debug(`[ChatPDF] ${toolName}: scope rejection - source "${identifier}" not in turn scope [${validIds.join(",")}]`);
    return `Error: document source "${identifier}" is outside this turn's source scope. Use list_sources to see available sources.`;
  }
  return null;
}

async function executeListSources(context: ToolExecutionContext): Promise<string> {
  const sources = context.session.getSources().filter(source => context.turnScope.has(source.id));
  if (!sources.length && context.external) return JSON.stringify({ sources: [] });
  if (!sources.length) return "No sources in this turn. Add relevant PDFs or images with add_zotero_item_to_session.";
  return JSON.stringify({ sources: sources.map(source => ({
    source_id: source.id, title: source.title, parent_key: source.parentKey || null, kind: source.kind || "pdf",
    ...(context.external ? { pinned: context.external.pinned.has(source.id) } : {}),
    status: source.status, read_with: source.kind === "image" ? "read_image" : "read_pdf_page",
  })), note: context.external ? undefined : "PDF text supports search and text-based reading. Inspect original page images for visual details when available." });
}

function normalizeYear(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function formatCreators(creators: string[]): string {
  if (creators.length === 0) return "unknown";
  return creators.join(", ");
}

function sessionStatusForItem(item: ZoteroItemSummary, session: ChatSession): string {
  if (!item.pdfKey) return "not in session";
  const source = session.getSource(item.pdfKey, item.libraryID);
  return source ? `in session (${source.status})` : "not in session";
}

function itemIdentity(item: ZoteroItemSummary) {
  const ids = (item.pdfKeys || (item.pdfKey ? [item.pdfKey] : [])).map(key => `${item.libraryID}:${key}`);
  return { item_id: `${item.libraryID}:${item.key}`, key: item.key, library_id: item.libraryID,
    source_id: ids.length === 1 ? ids[0] : null,
    ...(ids.length > 1 ? { source_ids: ids } : {}),
    ...(item.pdfKey === item.key && !item.parentKey ? { standalone_pdf: true } : {}) };
}

function compactItem(item: ZoteroItemSummary, full = false, query = "") {
  const matches = query ? Object.entries(searchFields(item)).filter(([, value]) => fuzzyTextScore(value, query) > 0) : [];
  const visible = matches.some(([field]) => ["title", "author", "year", "identifier"].includes(field));
  const hidden = !visible && matches.find(([field]) => ["abstract", "collection", "tag"].includes(field));
  return { ...itemIdentity(item), title: item.title, authors: item.creators, year: item.year, doi: item.doi,
    has_pdf: item.hasPdf, abstract_available: !!item.abstractNote,
    ...(query ? { matched: matches.map(([k]) => k) } : {}),
    ...(query && libraryQueryScore(item, query) < 20000 ? { partial_match: true } : {}),
    ...(hidden && !full ? { excerpt: searchExcerpt(hidden[1], query, 120) } : {}),
    ...(full ? { type: item.itemType, abstract: item.abstractNote, tags: item.tags, collections: item.collections } : {}) };
}

function formatZoteroItemSummary(item: ZoteroItemSummary, session?: ChatSession, index?: number, includeAbstract = true): string {
  const prefix = index !== undefined ? `${index}. ` : "";
  const lines = [`${prefix}${item.title}`];
  lines.push(`   key: ${item.key}`);
  if (item.libraryID !== undefined) lines.push(`   libraryID: ${item.libraryID}`);
  if (item.pdfKey) lines.push(`   pdf_key: ${item.pdfKey}`);
  if (item.pdfKey === item.key && !item.parentKey) lines.push("   standalone_pdf: yes");
  if (item.itemType) lines.push(`   type: ${item.itemType}`);
  if (item.year) lines.push(`   year: ${item.year}`);
  lines.push(`   creators: ${formatCreators(item.creators)}`);
  lines.push(`   has_pdf: ${item.hasPdf ? "yes" : "no"}`);
  if (session) lines.push(`   session_status: ${sessionStatusForItem(item, session)}`);
  if (item.collections.length) lines.push(`   collections: ${item.collections.join(", ")}`);
  if (item.tags.length) lines.push(`   tags: ${item.tags.join(", ")}`);
  if (!includeAbstract) lines.push(`   abstract_available: ${item.abstractNote ? "yes" : "no"}`);
  else if (item.abstractNote) lines.push(`   abstract: ${item.abstractNote}`);
  return lines.join("\n");
}

function formatZoteroAnnotationSummary(annotation: ZoteroAnnotationSummary, index: number): string {
  const lines = [`${index}. ${annotation.title}`];
  lines.push(`   annotation_key: ${annotation.key}`);
  lines.push(`   libraryID: ${annotation.libraryID}`);
  lines.push(`   type: ${annotation.type}`);
  if (annotation.itemKey) lines.push(`   item_key: ${annotation.itemKey}`);
  if (annotation.attachmentKey) lines.push(`   attachment_key: ${annotation.attachmentKey}`);
  if (annotation.pageLabel) lines.push(`   page: ${annotation.pageLabel}`);
  if (annotation.color) lines.push(`   color: ${annotation.color}`);
  if (annotation.year) lines.push(`   year: ${annotation.year}`);
  lines.push(`   creators: ${formatCreators(annotation.creators)}`);
  if (annotation.tags.length) lines.push(`   tags: ${annotation.tags.join(", ")}`);
  if (annotation.text) lines.push(`   highlighted_text: ${annotation.text}`);
  if (annotation.comment) lines.push(`   comment: ${annotation.comment}`);
  if (annotation.dateModified) lines.push(`   date_modified: ${annotation.dateModified}`);
  return lines.join("\n");
}

function formatCollectionSummary(collection: ZoteroCollectionSummary, index: number): string {
  const lines = [`${index}. ${collection.name}`];
  lines.push(`   key: ${collection.key}`);
  if (collection.libraryID !== undefined) lines.push(`   libraryID: ${collection.libraryID}`);
  if (collection.parentKey) lines.push(`   parent_key: ${collection.parentKey}`);
  if (collection.itemCount !== undefined) lines.push(`   item_count: ${collection.itemCount}`);
  return lines.join("\n");
}

function annotationQueryScore(annotation: ZoteroAnnotationSummary, query: string): number {
  const annotationContent = [
    annotation.text || "",
    annotation.comment || "",
    annotation.tags.join(" "),
  ].join(" ");
  const paperMetadata = [
    annotation.title,
    annotation.creators.join(" "),
    annotation.year || "",
  ].join(" ");
  return fuzzyTextScore(annotationContent, query) * 3 + fuzzyTextScore(paperMetadata, query);
}

async function executeSearchZoteroLibrary(args: Record<string, unknown>, context: ToolExecutionContext): Promise<string> {
  const query = String(args.query || "").trim();
  if (!query) return "Error: query is required.";

  return pageSearchRecords("search_zotero_library", args, context, async () => {
  const yearFrom = normalizeYear(args.year_from);
  const yearTo = normalizeYear(args.year_to);
  const itemType = String(args.item_type || "").trim().toLowerCase();
  const hasPdf = typeof args.has_pdf === "boolean" ? args.has_pdf : undefined;

  const allSummaries = (await getAllLibraryItems())
    .map(summarizeZoteroItem)
    .filter((item) => matchesSearch(item, query, String(args.search_field || "all"), String(args.match_mode || "broad")))
    .filter((item) => yearFrom === undefined || Number(item.year) >= yearFrom)
    .filter((item) => yearTo === undefined || Number(item.year) <= yearTo)
    .filter((item) => !itemType || (item.itemType || "").toLowerCase() === itemType)
    .filter((item) => hasPdf === undefined || item.hasPdf === hasPdf)
    .sort((a, b) => libraryQueryScore(b, query) - libraryQueryScore(a, query));
  return { heading: `Zotero library results for "${query}"`, records: allSummaries.map((item, i) => {
    if (context.external) return { brief: JSON.stringify(compactItem(item, false, query)), full: JSON.stringify(compactItem(item, true, query)) };
    const fields = Object.entries(searchFields(item)).filter(([, value]) => fuzzyTextScore(value, query) > 0);
    const excerpts = fields.filter(([field]) => !["title", "author", "year", "item_type"].includes(field)).map(([field, value]) => `   ${field}_excerpt: ${searchExcerpt(value, query)}`);
    return { full: formatZoteroItemSummary(item, context.session, i + 1),
      brief: formatZoteroItemSummary({ ...item, tags: [], collections: [] }, context.session, i + 1, false) +
        `\n   matched_fields: ${fields.map(([field]) => field).join(", ")}\n` + excerpts.join("\n") };
  }) };
  });
}

async function executeSearchZoteroAnnotations(args: Record<string, unknown>, context: ToolExecutionContext): Promise<string> {
  return pageSearchRecords("search_zotero_annotations", args, context, async () => {
  const query = String(args.query || "").trim();
  const itemKey = String(args.item_key || "").trim() || undefined;
  const libraryID = positiveIntegerOrUndefined(args.library_id);
  const annotationType = String(args.annotation_type || "").trim().toLowerCase();

  if (itemKey && !(getItemByKey(itemKey, libraryID))) {
    throw new Error(`Error: Zotero item "${itemKey}" was not found.`);
  }

  const allAnnotations = (await getAllAnnotations(itemKey, libraryID))
    .map(summarizeZoteroAnnotation)
    .filter((annotation) => !annotationType || annotation.type.toLowerCase() === annotationType)
    .filter((annotation) => !query || annotationQueryScore(annotation, query) > 0)
    .sort((a, b) => {
      if (query) {
        const scoreDifference = annotationQueryScore(b, query) - annotationQueryScore(a, query);
        if (scoreDifference !== 0) return scoreDifference;
      }
      return String(b.dateModified || "").localeCompare(String(a.dateModified || ""));
    });

  const heading = query
    ? `Zotero annotation results for "${query}"`
    : "Zotero annotations";
  const identity = (annotation: ZoteroAnnotationSummary) => ({
    source_id: annotation.attachmentKey ? annotation.libraryID + ":" + annotation.attachmentKey : null,
    item_id: annotation.itemKey ? annotation.libraryID + ":" + annotation.itemKey : null,
  });
  return { heading, records: allAnnotations.map((annotation, index) => ({
    full: context.external ? JSON.stringify({ ...annotation, ...identity(annotation) }) : formatZoteroAnnotationSummary(annotation, index + 1),
    brief: context.external ? JSON.stringify({ ...annotation, ...identity(annotation), text: searchExcerpt(annotation.text || "", query, 120), comment: searchExcerpt(annotation.comment || "", query, 120) }) : formatZoteroAnnotationSummary({ ...annotation, text: searchExcerpt(annotation.text || "", query), comment: searchExcerpt(annotation.comment || "", query) }, index + 1),
  })) };
  });
}

async function executeGetZoteroItem(args: Record<string, unknown>, session: ChatSession, signal?: AbortSignal, external = false): Promise<string> {
  const key = String(args.key || "").trim();
  if (!key) return "Error: key is required.";
  const libraryID = positiveIntegerOrUndefined(args.library_id);
  const item = getItemByKey(key, libraryID);
  if (!item) return `Error: Zotero item "${key}" was not found.`;
  if (item.deleted || (item as any).isInTrash?.()) return "Error: Zotero item is in trash.";
  if (external && args.detail === "summary") return JSON.stringify(compactItem(summarizeZoteroItem(item)));
  if (args.detail === "summary") return formatZoteroItemSummary(summarizeZoteroItem(item), session);
  if (args.detail !== undefined && args.detail !== "full") return "Error: detail must be full or summary.";
  if (external) return JSON.stringify({ ...itemIdentity(summarizeZoteroItem(item)), ...await inspectZoteroItem(item, signal) });
  return JSON.stringify({ ...await inspectZoteroItem(item, signal), session_status: sessionStatusForItem(summarizeZoteroItem(item), session) });
}

async function executeListZoteroCollections(args: Record<string, unknown>, context: ToolExecutionContext): Promise<string> {
  return pageSearchRecords("list_zotero_collections", args, context, async () => {
  const query = String(args.query || "").trim().toLowerCase();
  const allCollections = (await getAllCollections())
    .filter((collection) => !query || fuzzyTextScore(collection.name, query) > 0)
    .sort((a, b) => fuzzyTextScore(b.name, query) - fuzzyTextScore(a.name, query));
  return { heading: "Zotero collections", records: allCollections.map((collection, i) => {
    const text = context.external ? JSON.stringify(collection) : formatCollectionSummary(collection, i + 1); return { brief: text, full: text };
  }) };
  });
}

function getCollectionByKey(key: string, libraryID?: number): any | null {
  for (const lib of Zotero.Libraries.getAll()) {
    if (libraryID !== undefined && lib.libraryID !== libraryID) continue;
    try {
      const collection = (Zotero.Collections as any).getByLibraryAndKey?.(lib.libraryID, key);
      if (collection) return collection;
    } catch {
      continue;
    }
  }
  return null;
}

async function executeListCollectionItems(args: Record<string, unknown>, context: ToolExecutionContext): Promise<string> {
  return pageSearchRecords("list_collection_items", args, context, async () => {
  const key = String(args.collection_key || "").trim();
  if (!key) throw new Error("collection_key is required.");
  const collection = getCollectionByKey(key, positiveIntegerOrUndefined(args.library_id));
  if (!collection) throw new Error(`Zotero collection "${key}" was not found.`);

  const hasPdf = typeof args.has_pdf === "boolean" ? args.has_pdf : undefined;
  let rawItems: any[];
  try {
    const maybeItems = collection.getChildItems?.() || [];
    rawItems = typeof maybeItems?.then === "function" ? await maybeItems : maybeItems;
  } catch (e: any) {
    throw new Error(`Error reading collection "${collection.name || key}": ${e.message}`, { cause: e });
  }

  const allItems = rawItems
    .map((itemOrID) => typeof itemOrID === "number" ? Zotero.Items.get(itemOrID) : itemOrID)
    .filter((item): item is Zotero.Item => !!item && (item.isRegularItem?.() || (item.isPDFAttachment?.() && !item.parentItem)))
    .filter(item => !args.standalone_pdfs_only || (item.isPDFAttachment?.() && !item.parentItem && !item.deleted))
    .map(summarizeZoteroItem)
    .filter((item) => hasPdf === undefined || item.hasPdf === hasPdf);
  return { heading: `Items in Zotero collection "${collection.name || key}"`, records: allItems.map((item, i) => context.external
    ? { brief: JSON.stringify(compactItem(item)), full: JSON.stringify(compactItem(item, true)) } : ({
    full: formatZoteroItemSummary(item, context.session, i + 1),
    brief: formatZoteroItemSummary({ ...item, tags: [], collections: [] }, context.session, i + 1, false),
  })) };
  });
}

async function executeGetCurrentZoteroSelection(session: ChatSession, external = false): Promise<string> {
  const items = getSelectedZoteroItems();
  if (external) return JSON.stringify({ items: items.map(item => compactItem(summarizeZoteroItem(item))) });

  if (items.length === 0) {
    return "No current Zotero selection or open reader item was found.";
  }

  const lines = [`Current Zotero selection (${items.length} item${items.length === 1 ? "" : "s"}):`, ""];
  items.map(summarizeZoteroItem).forEach((item, i) => lines.push(formatZoteroItemSummary(item, session, i + 1), ""));
  return lines.join("\n");
}

function refreshOpenSourceChips(): void {
  for (const win of Zotero.getMainWindows()) {
    try {
      const root = (win as any).document?.querySelector("#chatpdf-root") as HTMLElement | null;
      if (root) refreshSourceChips(root);
    } catch {}
  }
}

async function executeAddZoteroItemToSession(args: Record<string, unknown>, context: ToolExecutionContext): Promise<string> {
  const { session } = context;
  const key = String(args.item_key || "").trim();
  if (!key) return "Error: item_key is required.";
  const item = getItemByKey(key, positiveIntegerOrUndefined(args.library_id));
  if (!item) return `Error: Zotero item "${key}" was not found.`;

  if (context.external) {
    const source_id = await resolveDocument(`${item.libraryID}:${item.key}`, context, true);
    context.external.pinned.add(source_id);
    return JSON.stringify({ source_id, pinned: true });
  }
  const added = await addZoteroItemToSession(item, session);
  if (added.sourceKey) context.turnScope.add(added.sourceKey);
  refreshOpenSourceChips();
  return added.message;
}

async function executeWebSearch(args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const query = String(args.query || "").trim();
  if (!query) return "Error: query is required.";
  const maxResults = positiveIntegerOrUndefined(args.max_results);

  const braveKey = (getPref("braveSearchApiKey") as string | undefined) || "";

  if (braveKey) {
    Zotero.debug(`[ChatPDF] web_search: using Brave Search, query="${query}"`);
    return await braveSearch(query, maxResults, braveKey, signal);
  } else {
    Zotero.debug(`[ChatPDF] web_search: using DuckDuckGo fallback, query="${query}"`);
    return await duckDuckGoSearch(query, maxResults, signal);
  }
}

async function braveSearch(query: string, maxResults: number | undefined, apiKey: string, signal?: AbortSignal): Promise<string> {
  const params = new URLSearchParams({ q: query });
  if (maxResults !== undefined) params.set("count", String(maxResults));
  const url = `https://api.search.brave.com/res/v1/web/search?${params}`;

  const res = await safeFetchText(url, {
    signal,
    maxBytes: DEFAULT_WEB_MAX_BYTES,
    allowedMimeTypes: /^application\/json$/i,
    headers: {
      "Accept": "application/json",
      "X-Subscription-Token": apiKey,
    },
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Brave Search API error (${res.status})`);
  }

  const data = JSON.parse(res.text);
  const results = (data.web?.results ?? []) as { title: string; description: string; url: string }[];
  Zotero.debug(`[ChatPDF] braveSearch: ${results.length} results for "${query}"`);

  if (results.length === 0) return `Web search results for: "${query}"\n\nNo results found.`;

  const lines = [`Web search results for: "${query}"\n`];
  const returnedResults = limitResults(results, maxResults);
  for (let i = 0; i < returnedResults.length; i++) {
    const r = returnedResults[i];
    lines.push(`${i + 1}. ${r.title}`);
    lines.push(`   ${r.description}`);
    lines.push(`   URL: ${r.url}`);
    lines.push("");
  }
  return lines.join("\n");
}

async function duckDuckGoSearch(query: string, maxResults: number | undefined, signal?: AbortSignal): Promise<string> {
  const params = new URLSearchParams({ q: query });
  const url = `https://html.duckduckgo.com/html/?${params}`;

  const res = await safeFetchText(url, {
    signal,
    maxBytes: DEFAULT_WEB_MAX_BYTES,
    allowedMimeTypes: /^text\/html$/i,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ChatPDF/1.0; Zotero)" },
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`DuckDuckGo search error (${res.status})`);
  }

  const html = res.text;
  Zotero.debug(`[ChatPDF] duckDuckGoSearch: got ${html.length} chars HTML for "${query}"`);

  const results: { title: string; snippet: string; url: string }[] = [];
  const resultPattern = /<div class="result[^"]*"[^>]*>[\s\S]*?<a class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;

  let m;
  while ((m = resultPattern.exec(html)) !== null) {
    const rawUrl = m[1].trim();
    const title = htmlToText(m[2]);
    const snippet = htmlToText(m[3]);
    results.push({ url: rawUrl, title, snippet });
    if (maxResults !== undefined && results.length >= maxResults) break;
  }

  // Fallback: simpler extraction
  if (results.length === 0) {
    const titlePattern = /<a class="result__a"[^>]+href="([^"]+)"[^>]*>([^<]*)<\/a>/g;
    while ((m = titlePattern.exec(html)) !== null) {
      results.push({ url: m[1].trim(), title: m[2].trim(), snippet: "" });
      if (maxResults !== undefined && results.length >= maxResults) break;
    }
  }

  Zotero.debug(`[ChatPDF] duckDuckGoSearch: parsed ${results.length} results`);

  if (results.length === 0) {
    return `Web search results for: "${query}"\n\nNo results found or parsing failed.`;
  }

  const lines = [`Web search results for: "${query}"\n`];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    lines.push(`${i + 1}. ${r.title}`);
    if (r.snippet) lines.push(`   ${r.snippet}`);
    lines.push(`   URL: ${r.url}`);
    lines.push("");
  }
  return lines.join("\n");
}

function htmlToText(html: string): string {
  const Parser = (globalThis as any).DOMParser || (globalThis as any).Zotero?.getMainWindow?.()?.DOMParser;
  if (!Parser) return html;
  const doc = new Parser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,template,svg,math,iframe,object,embed").forEach((node: Element) => node.remove());
  return (doc.body?.textContent || "").replace(/\s+/g, " ").trim();
}

async function executeWebFetch(args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const url = String(args.url || "").trim();
  if (!url) return "Error: url is required.";
  const requestedMax = positiveIntegerOrUndefined(args.max_bytes) ?? DEFAULT_WEB_MAX_BYTES;
  const maxBytes = Math.min(HARD_WEB_MAX_BYTES, requestedMax);

  Zotero.debug(`[ChatPDF] web_fetch: fetching ${url}`);

  const res = await safeFetchText(url, {
    signal,
    maxBytes,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ChatPDF/1.0; Zotero)" },
  });

  Zotero.debug(`[ChatPDF] web_fetch: status=${res.status}, url=${url}`);

  if (res.status < 200 || res.status >= 300) {
    return `Error fetching ${url}: HTTP ${res.status}`;
  }

  const text = /html|xhtml/i.test(res.contentType) ? htmlToText(res.text) : res.text;

  Zotero.debug(`[ChatPDF] web_fetch: cleaned content ${text.length} chars from ${url}`);
  return `Content from ${res.finalUrl} (${res.bytesRead} bytes, ${text.length} text characters):\n\n${text}`;
}
