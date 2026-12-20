# Changelog

## 0.10.5

- Return compact, ranked discovery pages with stable cursors. Remove reverse substring matches and support explicit author, field and match filters. Preserve complete records and exact Unicode text through bounded continuations.
- Read an unambiguous Zotero attachment directly by `source_id` from MCP. Keep optional source pinning, native mention scopes and original image inspection.
- Pair individual MCP servers in ChatPDF settings. Grant a fixed library, collection tree or item selection, restrict optional tools and revoke a credential independently. Unpaired writes require review by default.
- Return pending reviews immediately and check the outcome with `change_zotero_library` in `status` mode. Preserve scoped transaction checks, idempotent receipts and undo. Update the companion transport to 0.1.1 and reconnect to refresh the catalog.
- Support plural selection APIs on Zotero 10 and update locked dependencies for the release audit.

## 0.10.4

- Resolve standalone PDFs by DOI, ISBN, PMID, arXiv ID, ADS bibcode or article link with Zotero's native lookup. Check the first page and same-library matches before creating a parent or attaching the existing PDF to a matching record.
- Preview and undo PDF parent changes from native chat and MCP, including batches. Keep the original file, annotations and collection memberships. Reconnect MCP clients to discover `resolve_pdf_parent`.

## 0.10.3

- Update Zotero Plugin Toolkit to 6.0.0 so ChatPDF no longer registers the global plugin installation and debugging links. Restart Zotero after updating to clear handlers loaded by the previous version.
- Restore startup on Zotero 7 and create a fresh ChatPDF instance when the plugin is re-enabled or upgraded.

## 0.10.2

- Search saved conversations by paper/chat titles and visible message text with the shared `search_chat_history`, `read_chat_session` and `list_item_chats` tools. Read original historical messages with explicit pagination and versioned citations, and find conversations associated with one or more Zotero items.
- Add full-text history search, matching excerpts and read-only message previews that preserve the active chat and draft. Keep incremental search caches rebuildable, distinguish source availability from successful reads, and enforce source scope and revision checks on historical receipts.
- Create, inspect and update static SVG, Mermaid and TikZ drawings in native chat and MCP. Show inline images with enlarged previews, source inspection and PNG/SVG/source exports. Bundle offline renderers and fonts; preserve earlier interactive drawings as non-executing snapshots.
- Find text in the current chat with Ctrl/Cmd+F, next/previous navigation and scoped highlights across user messages and assistant answers.
- Synchronize model selection across settings and windows, capture one model configuration per reply, and retain replacement API keys in the intended saved profile without changing other accounts.
- Consolidate duplicate and obsolete tests while retaining storage, source permissions, cancellation, provider, rendering and security regressions. Adapt the image-fallback compaction fixture to the current tool catalog budget.
- Both TypeScript targets, lint, 60 test files / 502 tests, production packaging, bundled asset integrity and the update manifest passed; the dependency audit reported zero vulnerabilities. Native acceptance used Zotero 10.0.6; external MCP clients should reconnect to discover the added tools. PDF transcription behavior and existing Markdown caches are unchanged.

## 0.10.1

- Locate literal phrases, theorem headings, equation numbers and captions with the new shared `locate_pdf_content` tool. Return every matching context, PDF page, text-item rectangle, inspection region and clickable citation.
- Reuse revision-aware page text and geometry caches across native chat and MCP. Known-page queries avoid full-document extraction; matching handles case, whitespace, compatibility ligatures and line-end hyphenation without model calls or OCR.
- Open citation links at the matched PDF region and briefly highlight it without creating annotations. Support rotated pages and crop origins, reject stale locator coordinates after a file changes, and retain ordinary page links.
- Preserve allowed Zotero citation addresses when rendering assistant messages in Zotero's privileged document, using the existing sanitizer and unchanged allowlists.
- Share all 25 tools, switches and source permissions between native chat and MCP. External clients must refresh their tool catalog; region highlighting is handled by ChatPDF and other clients may only open the page.
- Type checking, lint, 56 test files / 486 tests and production packaging passed. Isolated Zotero 10.0.6 checks cover normal, rotated, crop and page links, cache reuse, native/MCP result parity, temporary highlights and absence of saved annotations. Bounds cover matching text items, not a whole equation or figure; unavailable geometry falls back to the page.

## 0.10.0

### PDF reading and shared tools

- Read requested PDF pages as complete Markdown with citations and reusable page caches. Use the current chat model with thinking disabled, or a separate saved visual profile; share duplicate requests through two conversion workers and refresh only explicitly requested pages.
- Inspect original pages and high-resolution regions separately: 200 DPI full-page previews and 600 DPI crops by default, with explicit resolution and image-size reporting.
- Share all 24 tool definitions, switches, source permissions and execution paths between native chat and the protocol 2 MCP bridge. Native chat works independently of the companion MCP process.
- Discover matching PDFs with one result per document, representative snippets and cumulative coverage; retrieve complete matching passages with explicit pagination. Return brief collection metadata by default and full abstracts and item metadata on request.
- Search and read Zotero notes, inspect subcollections, and apply scoped, reviewed collection/tag/note edits with conflict-safe undo, including deletion of empty collections after moves.

### Reliability and interface

- Keep long reading sessions moving by replacing previously delivered images with stable rereadable references. Preserve fresh evidence, complete text and tool receipts; recover oversized requests without imposing a cumulative reading quota.
- Retry transient HTTP failures within explicit bounds, and fall back visibly to text only after an explicit image-input rejection. Authentication failures, rate limits and invalid images do not mark a model as image-incompatible.
- Unify live, historical and restored background replies; simplify the header and source controls, improve narrow-panel layouts, and retain complete expandable usage, reasoning and tool details.
- Fix cross-chat cancellation, stale history loads, edit/resend races, cancelled-state persistence, composition-key submission, scroll following and generated titles overwriting user renames.
- Add native model menus, DeepSeek/OpenCode Go/Custom provider profiles, isolated provider drafts, history search and durable pins. Preserve existing settings, source identities and library permissions.
- Update KaTeX and synchronized bundled styles/fonts, refresh vulnerable build dependencies, and upgrade Vitest to 4.1.12 to fix the mocker security advisories.

### Compatibility and validation

- Retire whole-document MinerU/vision/self-check jobs and the protocol 1 bridge. Existing caches and credentials are preserved; external MCP clients need the matching protocol 2 companion and a refreshed tool list. No external OCR engine is required.
- Type checking, lint, 53 test files / 456 tests and production build passed. Isolated Zotero 10.0.6 tests cover native/MCP cache sharing, image review, model selection, retries and persistence. The user also reported successful real-world testing; these checks do not establish a controlled mathematical-recognition benchmark or certify Zotero 7-9.

## 0.9.5

- Remove the plugin's lower initial generation allowance: automatic requests use the resolved model output maximum from the first call, across agent responses, checkpoints, and titles.
- Reserve that complete capacity when planning context and retain automatic continuation at the service limit. Explicit user ceilings and cancellation/no-progress safeguards remain in effect.

## 0.9.4

- Resolve generation allowances independently of context space: official DeepSeek uses its documented mode defaults (8K without thinking, 64K with thinking, 128K at maximum effort), bounded by model capacity. Unknown endpoints require an explicit per-request limit.
- Reserve the complete generation allowance before accepting input; compact complete exchanges instead of silently shrinking output. Preserve manual ceilings through agent and checkpoint retries, and keep visible-text targets separate from reasoning budgets.
- Show the effective generation allowance separately from context occupancy and model maximum; record sanitized request policy, finish reason, and provider usage for agent, checkpoint, and title calls.

## 0.9.3

- Recover automatically from output-token exhaustion: retry reasoning-only responses with a larger model-bounded allowance and continue visible partial answers without moving earlier text.
- Preserve incomplete attempts and usage in history without executing truncated tool calls or replaying completed operations; retain cancellation and no-progress safeguards.

## 0.9.2

- Fix automatic model-capacity discovery in Zotero's privileged scope by using the main window's AbortController when the global constructor is unavailable.
- Cover model discovery and cancellation without a global AbortController in regression tests.

## 0.9.1

- Resolve model token capacity from endpoint metadata or explicit model-profile overrides; replace character-based compaction and delivery budgets with locally tokenized request estimates and output reservations.
- Preserve stable provider prefixes, bound checkpoint retries by model limits, and record exact Unicode-safe result page ranges without replaying completed tools.
- Display working-context token estimates separately from cumulative provider usage; retain character counts for document sizes and retrieval positions.
- Remove unused document-embedding/truncation code and obsolete capacity settings; normalize legacy tool histories and back up older sessions before atomic schema migration.


## Historical development notes (superseded)

The entries below record earlier conversion and bridge designs. They are retained for history; the 0.10.0 notes above describe the current implementation.

- Add a default vision PDF-to-Markdown engine using Zotero PDF.js, independent conversion model profiles, bounded parallel requests, page-image caching, and a Reconvert action; retain MinerU as an optional engine.
- Gate cache replacement on page coverage, formula syntax and chunk/line consistency; split invalid output, preserve cancellation, back off transient API failures, and resume validated staged chunks without mixing old assets or changed PDFs.
- Emit chunk markers for single-chunk MinerU conversions and use the automatic image-token estimate for supported Go DeepSeek profiles.

### New Features

- Add one shared conversion manager with owner-aware global deduplication, asynchronous status, and v3 manifests containing stable document and Zotero library identity.
- Add one exact-protocol `POST /chatpdf/v1` loopback endpoint for MCP cache discovery, library mapping, current Zotero
  selection, and conversion start/list/status/cancellation without exposing MinerU credentials.
- Add an atomic conversion registry with restart recovery, safe MinerU batch resume points, terminal retention, and
  explicit `cancelled` and `interrupted` states.

### Changed

- Enrich legacy ready-cache manifests with canonical document, library, attachment, and parent-paper identity on a
  cache hit without re-running MinerU or modifying the cached Markdown.
- Sanitize conversion progress and errors before public bridge responses and registry persistence.
- Route both the ChatPDF UI and local MCP requests through the same conversion manager and atomic Markdown cache.
- Stage Markdown, chunks, manifests, and assets per job and replace a canonical document only after full success, so
  forced or failed reconversions preserve the previous ready document.
- Split MinerU work into submit, upload, poll, download, extract, and commit stages and persist resumable batch/chunk
  progress without tokens or signed upload URLs.
- Preserve reused chunk assets in private staging, repair interrupted swaps at startup, and retry transient Windows
  directory moves while keeping the previous ready document readable on failure.
- Keep project documentation in English except for the English and Simplified Chinese README files.

## 0.8.7

### Fixed

- Isolate ChatPDF resizing from Zotero's internal panes, explicitly size the complete Zotero content root for XUL layout, and recover clearly corrupt persisted native context-pane widths.

## 0.8.6

### Fixed

- Replace nearest-sibling XUL splitter resizing with explicit full-layout panel resizing, including reliable width persistence, window-aware clamping, keyboard resizing, and cleanup of temporary Zotero layout overrides.

## 0.8.5

### Fixed

- Remove the 50%-of-window maximum width so the ChatPDF side panel can be resized across the available Zotero workspace.
- Preserve normal native cursor navigation and avoid stealing focus from another editor when an asynchronous response or conversion-and-send flow finishes.

## 0.8.4

### New Features

- Add a read-only Zotero annotation agent tool that can list annotations or search highlighted text, comments, tags, and corresponding paper metadata.

### Fixed

- Validate release versions, XPI metadata, update URLs, compatibility bounds, and SHA-512 hashes before publishing; keep the fixed update-manifest release from replacing the latest user-facing release.

### Security

- Override the vulnerable transitive `adm-zip` dependency with version 0.6.0; `npm audit --audit-level=low` reports no known vulnerabilities.

## 0.8.3

### Fixed

- Read Firefox DNS callback results through `nsIDNSAddrRecord`, restoring `web_search` and `web_fetch` in Zotero 7 while retaining private-network validation.

### Security

- Replace regex-only Markdown cleanup with a DOM tag/attribute allowlist and regression tests for dangerous elements, event handlers, URL schemes, SVG, and privileged local images.
- Route web tools through a safe HTTP client that blocks local/private/reserved targets, revalidates redirects, checks DNS and MIME, enforces timeouts, and streams bounded responses.
- Default LLM debug logs to metadata-only mode, with explicit off/full options and retention cleanup.
- Update vulnerable transitive dependencies through reviewed package overrides; the production and development dependency audit now reports no known vulnerabilities.

### Changed

- Introduce library-qualified `libraryID:key` source identities, cache keys, and Zotero tool parameters while keeping legacy caches readable.
- Define per-turn source scope from editor mentions; turns without mentions use all session sources, and only in-scope pending conversions block sending.
- Propagate request cancellation through the LLM client, tools, web requests, MinerU polling/download/extraction, session mutations, and UI callbacks.
- Run read-only tool batches concurrently and all batches containing mutations serially in model order.
- Preserve complete current tool output and add explicit size/token estimates, while compacting old tool bodies into provenance records for later prompts.
- Add a configurable `contextMaxChars` budget that fails explicitly before provider submission.
- Replace module-global panel state with per-Zotero-window state and deterministic editor/listener/stream cleanup.
- Make session, history-index, document, chunk, and manifest writes serialized and atomic; rebuild missing/corrupt indexes and prevent deleted sessions from being resurrected by late background saves.
- Persist failed and cancelled assistant terminal states, and persist cleared or source-only sessions.
- Add configurable MinerU language and timeout settings with accurate stage-specific errors.
- Improve narrow-pane behavior with container queries, wrapping controls, and scrollable expanded tool results.

### Developer Experience

- Add TypeScript, ESLint, Vitest, CI, and the unified `npm run verify` command.
- Add regression tests for source identity/TurnScope, safe web access, Markdown sanitization, session restoration, and context budgeting.
- Rewrite the README as a concise user guide and maintain the contributor guide, LLM workflow, and changelog in English.
- Add a real Zotero screenshot and clarify the project's personal-use scope and AI-assisted customization path.
- Remove obsolete Claude-specific files, roadmap/review artifacts, unused legacy code and exports, localization scaffolding, and template icons.

## 0.8.0

### New Features

- Add Zotero library agent tools for searching items, inspecting metadata, listing collections, reading the current selection, and adding/converting relevant PDFs from chat.
- Add clickable source chips so chat sources and message source snapshots can open their Zotero PDFs.
- Add a Windows `curl.exe` fallback for MinerU result ZIP downloads when Zotero fetch and Zotero.HTTP cannot reach the MinerU CDN.

### Changed

- Give the agent more autonomy to add and convert relevant Zotero PDFs while keeping broad conversion caution as guidance instead of a hard guard.
- Improve live agent rendering so streamed assistant text is not duplicated around tool-use blocks.
- Make Zotero library and collection matching more forgiving with partial, case-insensitive search.

## 0.7.0

### Fixed

- Preserve MinerU result ZIP assets beside each converted PDF so Markdown image links have matching local files.
- Fall back to Zotero.HTTP when Zotero fetch fails to download a completed MinerU result ZIP.
- Normalize MinerU ZIP asset paths before writing them so Windows Zotero builds do not reject slash-delimited relative paths.
- Store new conversions under `documents/<attachment-key>/document.md` while keeping older root-level Markdown caches readable.
- Add stage-specific MinerU network errors for upload URL requests, PDF uploads, result polling, and result ZIP downloads.
- Add MinerU host permissions for the API host, OSS upload host, and result CDN host.

### Changed

- Bump converted document manifests to version 2 so old chunk caches without assets are reconverted.
- Refresh the README to describe the current agent-only workflow, long-document tools, MinerU asset cache layout, and CDN troubleshooting.

## 0.6.0

### New Features

- Long PDF conversion through MinerU page-range chunks, with progress and cached chunk reuse so failed conversions can resume without starting over.
- Long-document chat tools for chunk listing, chunk reading, and document search, allowing the agent to navigate books and large converted PDFs without loading the entire document at once.

### Changed

- MinerU polling allows longer-running chunks and uses smaller page ranges for more reliable conversion of book-length PDFs.
- The agent prompt prefers search and chunk reads for long documents.

## 0.3.0

### New Features

- Persistent side panel that stays visible on the right side of the Zotero window.
- Background stream persistence so LLM generation can continue while you switch items or browse history.
- Stop button for MinerU conversions in progress.
- Message timestamps for user and assistant messages.
- Precise history timestamps.
- LLM-generated session titles after the first response in a new chat.
- Editable session titles in the history list.
- Per-message source snapshots displayed below user messages.
- Reader tab drag-and-drop support for adding sources.

### Fixed

- Preserve partial assistant responses in session history when generation is stopped mid-stream.

## 0.2.0

### New Features

- Editable system prompt in the preferences panel, with English and Chinese reset defaults.
- Edit and resend user messages.
- Copy assistant messages as raw Markdown.
- Collapsible reasoning/thinking block for compatible thinking models.
- Document size indicators on source chips.
- Total context usage summary below source chips.
- Resizable source area.
- Send guard for pending or converting sources.
- KaTeX rendering for LaTeX math delimiters.

### Changed

- Renamed preference `maxContextChars` to `maxDocumentChars` and raised the document content budget default to 300,000 characters.
- Added `[ChatPDF]` debug logging throughout the LLM pipeline.

### Fixed

- Fixed duplicate user messages in LLM requests by building messages before adding the current user message.
- Fixed stale DOM after edit-resend by re-rendering from session state.
- Fixed preference panel initialization timing by retrying until pane elements are available.
- Added clearer truncation feedback for large documents.

## 0.1.0

- Initial release.
