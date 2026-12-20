# AGENTS.md - Project Guide for AI Assistants

## Project Summary

ChatPDF is a Zotero 7-10 plugin for chatting with research papers through OpenAI-compatible LLM APIs. PDF reading uses on-demand, page-level Markdown transcription. The helper defaults to the current chat model with thinking disabled, or a separately selected saved visual-model profile. Original page images remain available through inspect_pdf_page for careful review. Local extracted text supports discovery and navigation. Native chat and MCP share the same service and page caches. No external OCR service is required.

Current scope excludes external OCR engines and a dedicated scanned-document workflow. Vision transcription of requested pages is supported. Keep the findings in `docs/local-ocr-options.md` as deferred research, not an implementation task or dependency. See `docs/project-status.md` for the working-tree status and the external Zotero MCP compatibility boundary.

- GitHub: `ruijie-xi/zotero-chat-pdf`
- Add-on ID: `chatpdf@zotero-plugin`
- Namespace: `chatpdf`
- Preference prefix: `extensions.zotero.chatpdf`
- Current release line: `0.10.x`

## Runtime and Stack

- TypeScript bundled by esbuild through `zotero-plugin-scaffold`
- Build target configured in `zotero-plugin.config.ts` (`firefox140`)
- Raw DOM UI only; do not introduce React or another UI framework
- Zotero privileged APIs including `ItemPaneManager`, `MenuManager`, `PreferencePanes`, `IOUtils`, `PathUtils`, and `Zotero.Prefs`
- Markdown rendering with `marked`, KaTeX, XHTML post-processing, and a DOM allowlist sanitizer
- TipTap/ProseMirror editor with XHTML namespace patching

The add-on runs in Zotero's Firefox chrome context, not Node.js. Runtime code must use existing Zotero/Firefox patterns instead of `fs`, `path`, `require`, or unchecked browser-only APIs.

## Build, Test, and Release

```bash
npm ci
npm run verify
npm audit --audit-level=low
npm start
npm run release -- patch --yes
```

`npm run verify` runs type checking, ESLint, Vitest, and the production build. Production output is `.scaffold/build/chat-pdf.xpi`.

The release command updates package files, creates a commit/tag, and pushes. Tags matching `v*` trigger `.github/workflows/release.yml`. Run a release only from a clean tree and only when explicitly requested.

## Architecture

Core modules:

- `src/hooks.ts`: lifecycle, preferences, menus, and window injection.
- `src/modules/chat-panel.ts`: side-panel DOM, resizing, drag/drop, and UI coordination.
- `src/modules/panel-state.ts`: one state object per Zotero window, including session, editor, streams, abort controllers, and cleanup.
- `src/modules/send-handler.ts`: TurnScope resolution, send lifecycle, streaming UI, terminal states, autosave, and titles.
- `src/modules/agent-loop.ts`: LLM/tool iterations, scheduling, callbacks, and accumulated usage.
- `src/modules/image-window.ts`: soft request-history watermarks and one-way offload of already-delivered images; fresh evidence is protected, and total reading is not capped.
- `src/modules/llm-client.ts`: OpenAI-compatible requests, SSE parsing, tool-call accumulation, and provider thinking fields.
- `src/modules/tool-registry.ts`: the sole tool schemas, order and risk metadata for native chat and MCP.
- `src/modules/tool-settings.ts`: individual tool switches, default all enabled.
- `src/modules/tools.ts`: shared validation, authorization and execution.
- `src/modules/tool-channel.ts`: isolated MCP sessions, image/result delivery and cancellation.
- `src/modules/safe-web-client.ts`: public HTTP(S), DNS/redirect validation, timeout, MIME, and response limits.
- `src/modules/chat-session.ts`: session sources, per-turn source scope, messages, prompt construction, and serialization.
- `src/modules/chat-history.ts`: atomic session/index persistence, recovery, and deletion tombstones.
- `src/modules/source-identity.ts`: `libraryID:key` source identity and cache keys.
- `src/modules/source-chips.ts`: stable source controls for direct PDF/image reading.
- `src/modules/chatpdf-bridge.ts`: protocol 2 loopback transport for the shared tool channel.
- `src/modules/pdf-markdown.ts`: page-level Markdown caching, two-worker conversion queue, shared reads and cancellation.
- `src/modules/pdf-transcription.ts`: isolated visual transcription, model selection, disabled thinking and bounded responses.
- `src/modules/pdf-text.ts`: revision-aware local text search and on-demand page image caches.
- `src/modules/vision-support.ts`: advisory metadata and explicit image-input rejection classification.
- `src/modules/pdf-renderer.ts`: Zotero PDF.js page rasterization in a disposable XUL browser.
- `src/modules/markdown-renderer.ts`: Markdown/KaTeX to sanitized XHTML-safe HTML.
- `src/modules/debug-log.ts`: metadata/off/full logging and retention.

See `docs/llm-workflow.md` for details.

## LLM and Tool Rules

Chat is agent-only. `handleSend()` builds provider messages before adding the current user message, so the current message is not duplicated.

- Native chat and external MCP use the same registry and executor. Never add MCP-only schemas or duplicate document/library logic. `disabledTools` filters discovery and is checked again at execution; existing library edit permissions remain enforced. See `docs/shared-tools.md`.
- One `ToolExecutionContext` carries session, TurnScope, abort signal, request ID, and window ID through a send.
- Read-only tools may run concurrently. If a batch contains a mutating tool, execute the whole batch serially in model order.
- Abort errors must terminate the turn; do not convert them into ordinary model-visible tool errors.
- Store complete tool results before delivery. Apply the explicit shared text delivery limits (default 8,000 locally estimated tokens per result and 16,000 per native batch); return exact ranges or stable search cursors, never silently discard overflow. Search matching and ranking must use full fields before compact formatting. No cumulative reading quota applies.
- Preserve provider-specific DeepSeek and Gemini thinking/replay fields only for compatible endpoints.

## Source and Session Rules

- `ChatSession.sources` is the persistent SessionLibrary.
- Stable source identity is `libraryID:attachmentKey`; a bare key is valid only when unique.
- Editor source mentions define TurnScope. With no mentions, the turn uses all session sources.
- Message source snapshots are historical display data, not session restoration authority.
- Document tools must enforce TurnScope. MCP can resolve an exact attachment into its own scope. Native mentions retain their normal restrictions.
- Trust only grants authenticated at the bridge. Recheck the principal, tool switches, scope and revisions before writes. Return pending external reviews immediately and keep receipts isolated per principal.
- Removing a source must cancel its active turn and revoke delivery of pending page/image reads.
- Failed and cancelled assistant turns are persisted terminal states.
- Clear must persist an empty session; deletion must not be undone by late background saves.

## Preferences

Preference defaults live in `addon/prefs.js`, types in `typings/prefs.d.ts`, UI in `addon/content/preferences.xhtml`, and labels in `addon/locale/en-US/preferences.ftl`. Update all four surfaces together.

| Key | Type | Default |
| --- | --- | --- |
| `llmApiBase` | string | `https://api.deepseek.com/v1` |
| `llmApiKey` | string | `""` |
| `llmModel` | string | `deepseek-flash` |
| `llmThinkingMode` | string | `default` |
| `llmThinkEffort` | string | `default` |
| `cacheDir` | string | `""` |
| `systemPrompt` | string | `""` |
| `modelProfiles` | string | `[]` |
| `activeProfile` | string | `""` |
| `pdfTranscriptionProfile` | string | `""` (current chat model) |
| `agentMaxIterations` | number | `10` |
| `toolResultTokenLimit` | number | `8000` (local estimate; per textual result) |
| `toolBatchTokenLimit` | number | `16000` (local estimate; native batch) |
| `mcpClients` | string | `[]` (paired server grants with digests only) |
| `mcpDefaultAccess` | string | `ask` (unpaired clients, also `readonly` or `paired`) |
| `mcpTextBytes` | number | `8192` (per external text result, minimum 1024) |
| `agentLibraryEditMode` | string | `ask` (review each batch; optional selected/collection/library scope) |
| `contextWindowTokens` | number | `0` (automatic) |
| `inputTokenLimit` | number | `0` (automatic) |
| `maxOutputTokens` | number | `0` (automatic) |
| `requestedOutputTokens` | number | `0` (automatic) |
| `imageTokenReserve` | number | `0` (automatic) |
| `tokenizerMode` | string | `auto` |
| `modelCapabilitiesRevision` | number | `0` (internal refresh revision) |
| `disabledTools` | string | `[]` (JSON array of disabled names; all tools enabled by default) |
| `braveSearchApiKey` | string | `""` |
| `debugLogMode` | string | `metadata` |
| `debugLogRetentionDays` | number | `7` |

## UI, Security, and I/O Rules

- Create XHTML elements with `createElementNS()` or the existing `h()` helper.
- All `innerHTML` content must pass the established rendering/sanitization path.
- Use the `chatpdf-` class prefix and Zotero theme variables.
- Do not weaken the DOM allowlist to make one provider response render.
- Web tools must go through `SafeWebClient`; do not bypass private-address, redirect, MIME, timeout, or response-size checks.
- Use `IOUtils`, `PathUtils`, and `atomicWrite()` for persistent targets. Do not write session/index/cache targets directly.
- Avoid module-load calls across circular imports.

## Debugging and Verification

- Use `Zotero.debug("[ChatPDF] ...")` or helpers in `src/utils/log.ts`.
- Debug files live under `<cacheDir>/debug-logs/`; metadata-only is the default.
- The preferences pane has a sanitized LLM API test panel.
- Add or update unit tests for pure domain/security logic.
- After any code change, run `npm run verify`.
- When Zotero is installed, prefer a real panel smoke test with isolated profile/data/cache directories. Never copy credentials into that profile unless explicitly authorized.

## Documentation and Git Hygiene

- Keep all project documentation in English except `README.md` and `README.zh-CN.md`.
- Keep unrelated user changes out of any commit.
- Do not commit `.scaffold/`, local environment/cache/debug files, credentials, or scratch artifacts.
- Do not stage, commit, tag, push, or release unless the user asks.
