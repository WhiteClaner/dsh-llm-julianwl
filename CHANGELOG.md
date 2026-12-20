# Changelog

All notable changes to this project are documented in this file. The project
follows a lightweight versioned changelog; versions are also the plugin's
`package.json` version.

## [1.3.15] - 2026-12-20

### Fixed

- Attachment-first requests no longer leave an empty site conversation group
  behind when they emit the deterministic extraction tool call.
- Anchor prompts keep the current turn's tool call and result ahead of older
  history when the request-size budget is tight.
- Tool results are escaped so file contents or fetched pages cannot forge a
  conversation turn or inject protocol markers.
- The streaming parser recognizes attribute-style opening tags such as
  `<tool_call type="function">` when split across chunks.
- A JSON answer is no longer turned into a tool call when the request has no
  tools available.
- A cancelled catalog fetch no longer caches the built-in fallback list for
  other callers; an unexpected catalog shape is rejected instead of cached as
  empty, and body-read aborts/timeouts surface as `ABORTED` / `TIMEOUT`.
- Login failures (for example 用户不存在) are classified as `AUTH` instead
  of `MODEL_UNSUPPORTED`; HTTP 5xx is always `SERVER`.
- Token-only configuration can sign in through `ensureToken`.
- Group cleanup goes through the authenticated request path, so an expired
  token is refreshed instead of silently failing every delete.
- The login dialog no longer re-opens by itself after dismissal when saved
  credentials are stale.
- The web client no longer aborts all registrations when `shell.bottom` is
  occupied; its three components share one state poll instead of three.
- Web client requests time out, failed logins show their error, dismissed or
  failed forms clear the typed password, and balance labels are localized.
- Truncation never splits a surrogate pair; schema compaction keeps
  conditional keywords and `__tool_help` shrinks schema text before slicing.
- Attachment reminders only claim the latest message when true, and quoted
  tool output is no longer treated as a user attachment.
- Shell repair keeps real newlines between Python statements and restores
  drive-letter paths decoded into control characters.
- The tool-round limit counts answer-continuation rounds, and the two site
  search retry prompts now differ.

## [1.3.14] - 2026-12-20

### Fixed

- Tool calls whose `type` discriminator is `tool_call`/`tool_use` no longer lose their arguments when the payload uses OpenAI-style `function.arguments` or flattens arguments onto the call object.
- Models that emit a trailing comma before a closing `}`/`]` in a tool call are repaired instead of silently dropping the call; JSON scalars/arrays passed as `arguments` are wrapped into an object so execution does not fail.
- Real conversation history now wins over synthetic `runtime-context`/`skill-catalog` notices when the site's request-size budget is tight; optional notices are also shed first when an assembled prompt is over budget.
- A short closed code snippet followed by a long prose answer is no longer mistaken for a file artifact and replaced by a tool nudge.
- Concurrent `listCatalog()` callers now share the built-in model-list fallback when the site's catalog endpoint fails, instead of one caller receiving a raw rejection.
- `npm run check` now reports a failed syntax-check spawn explicitly instead of mislabeling every file as a syntax error.

## [1.3.13] - 2026-12-19

### Fixed

- Restarting DSH no longer forces a fresh JulianWL login when the account was
  already saved. The plugin now declares `credentials` in its Cordis `inject`
  list so it waits for the credentials service instead of applying before
  `ctx.get('credentials')` is ready on a cold start.
- Added a lazy saved-account recovery path: `ensureLogin()`, the periodic
  `tick()`, the state route, and the refresh route re-read the
  `llm-julianwl/account` grant record if no in-memory account exists yet, so a
  late-available credentials service can no longer leave `needsLogin` stuck at
  true until the password is typed again.

## [1.3.12] - 2026-12-19

### Fixed

- Tool-call parsing no longer breaks when the model writes content that itself
  contains protocol tags. A literal `</tool_call>` or `<think>...</think>`
  inside a `write`/`edit` payload (for example when editing this plugin's own
  source or docs) now stays literal string content instead of closing the tool
  call early or being stripped as reasoning.
- Replaced the separate think/tool stream passes with a unified
  `StreamingContentParser`: reasoning outside tool calls is still separated,
  tool-tag text inside a think block is never executed as a tool call, and
  `think` tags inside tool JSON are never treated as reasoning.
- After a local tool already returned usable output, the guard no longer treats
  a legitimate "file created / saved" confirmation as a refusal. That false
  positive discarded the real final answer and sent a post-tool nudge; only
  genuine "no local tools / cannot access files" refusals, canned errors, and
  meta-misread replies trigger the post-tool nudge now.
- The tool-use guard keeps long code blocks and HTML/SVG artifacts buffered
  past the 2,500-character prose threshold, so long code-only replies can still
  be materialized into a real `write` tool call instead of streaming to chat.
- Image attachments with a focused request now emit a deterministic
  `describe_image` call when that local tool is available (or
  `capability_request` with `pdf-image` when it is not) instead of only reading
  file metadata with `pwsh`; the describe prompt strips the attachment metadata
  note so the model receives the user's actual question.
- `/api/llm-julianwl/refresh` now reports `ok: false` with HTTP 401 when login
  failed, instead of returning success with an unauthenticated state.
- Absolute artifact paths written with forward slashes (`C:/Users/.../x.html`)
  are honored, and desktop path aliases also check a localized `桌面` folder.
- The attachment guide now tells the model how to call `describe_image` for
  image attachments.

## [1.3.11] - 2026-12-19

### Fixed

- `collectAttachments` now recognizes DSH v8's text-rendered attachment note
  (`[File "name.pdf" (...): verbatim read-only copy saved at "..."]`) in
  addition to structured `file` blocks. Without this, attachment detection saw
  zero attachments and every attachment guard was skipped.
- Normalized double-escaped Windows paths from that text note so the generated
  `pwsh` command uses `C:/Users/...` instead of an invalid `C://Users//...`.
- The deterministic PDF extractor now selects a Python interpreter that can
  actually import `pypdf` (preferring the local Python313 install) instead of
  relying on whichever `python` happens to be first on PATH.
- `normalizeShellCommand` now also repairs Python invocations with flags
  (`python -X utf8 -c ...`) whose `\n` escapes were decoded into real newlines.
- Turn-level tool results now stay usable if any tool call in the turn
  succeeded, even when a later exploratory call failed. The guard also catches
  Gemini's "truncated JSON fragment / no clear task" misread (English and
  Chinese "被截断的工具声明/协议片段" variants) and nudges it to answer from the
  extracted attachment text.
- PDF extraction output now includes a whole-document heading outline (all
  detected chapters/subheadings with page numbers) plus the opening excerpt, so
  the model can summarize the entire 106-page document instead of only its
  first few pages.
- Added an automatic outline-completeness guard: when Gemini stops after only
  part of the document outline (e.g. a table ending at chapter 3), the plugin
  keeps the partial text and requests a continuation covering the missing
  top-level chapters, up to 3 times. Continuation text is appended into the
  same assistant message without restarting or dropping earlier content.
- Deterministic attachment extraction now runs **before** asking the model on
  an attachment-focused request with no usable tool result yet. Gemini could
  otherwise generate its own malformed `pwsh` calls for three consecutive
  steps (missing `description`, bad Python syntax, broken heredoc) and then
  still refuse after the failed tool results. The adapter now emits the
  canonical `pwsh` + `pypdf` extraction call directly on the first step; Gemini
  only receives the extracted text and writes the analysis.
- Added optional guard diagnostics (`%TEMP%/dsh-julianwl-trace.flag` enables
  `%TEMP%/dsh-julianwl-diag.log`) to verify guard flags in a live DSH run.

## [1.3.10] - 2026-12-19

### Fixed

- Gemini could still refuse after a tool call (e.g. after a malformed `pwsh`
  command returned an error), producing "当前可用的工具列表中没有 write 或 pwsh
  本地工具". The adapter now:
  - keeps the guard active on post-tool steps and distinguishes usable tool
    results from failed ones (`[stderr]`, `ModuleNotFoundError`, …);
  - emits a deterministic `pwsh` extraction call itself when an
    attachment-focused request is refused (or after a failed tool call):
    extracts the PDF with `pypdf`, writes the full text to
    `%TEMP%/dsh-julianwl-attachment-<hash>.txt`, and returns page/char counts,
    the full-text path and the first 5,000 characters — no model tool
    compliance needed;
  - sends a dedicated "answer from the existing tool result" nudge once a
    usable extraction result exists, instead of asking the model to call tools
    again;
  - forces full anchor prompts (not delta-only) on every step of an
    attachment-focused request, so tools and attachment instructions are always
    present after tool results;
  - reframes the prompt protocol as plain-text markup rather than claiming
    native tool support, to reduce refusal loops.

## [1.3.9] - 2026-12-19

### Fixed

- Gemini (e.g. `gemini-2.5-pro-exp-03-25@search`) sometimes answered an
  attached-file request by claiming it had no local file/shell tools instead of
  calling `pwsh`/`read`. The local-file tool guard now also covers analysis /
  reading / summarizing requests and any message carrying a file attachment,
  catches "no local tools" and canned generic refusals, and sends up to three
  corrective nudges with a copy-ready `<tool_call>` example that uses the real
  attachment path (forward slashes, PowerShell single-quoted path, `pypdf`).
- The anchor/delta prompt now pins a `[User attachments — real local files on
  this machine]` section (plus a final reminder) listing real local paths, a
  JSON-safe forward-slash path, and an explicit instruction not to answer from
  web-search summaries.
- Site web search is skipped for attachment-focused requests that do not ask
  for fresh web information, so the injected summary neither wastes quota nor
  distracts the model from reading the attachment.
- Extracted guard heuristics to `lib/guard.js` and added guard/prompt tests.

## [1.3.8] - 2026-12-19

### Fixed

- Shell tool commands now repair common JSON-decoding damage from model output:
  a single backslash in a Windows path such as `\files` no longer turns into a
  form-feed/control character, and literal `\n`/`\t` escapes inside
  `python -c` single-quoted strings no longer become raw newlines/tabs that
  break the command.
- Added tool-protocol guidance: when a local tool fails, retry with simpler
  quoting or another listed tool and do not claim to lack file/shell tools;
  for PDF/Office attachments prefer `capability_request` capabilities or
  simple single-quoted paths.

## [1.3.7] - 2026-12-19

### Fixed

- DSH file attachments were rendered only as a name/size placeholder without
  their local storage path, so models asked the user for permission or the
  file location instead of reading the attached PDF/file with local tools.
  The adapter now resolves each `file` attachment through DSH's `attachments`
  service (with a storage-path fallback) and includes its real local path in
  the rendered conversation and tool protocol instructions.
- Added a prompt rendering test for file attachments with local paths.

## [1.3.6] - 2026-12-19

### Fixed

- Models such as `grok-4.1` may emit a `<think>...</think>` reasoning block
  inside the ordinary content stream. The adapter now splits those inline
  think blocks into DSH reasoning blocks instead of showing them in the final
  answer, including across streamed chunk boundaries and unclosed blocks.
- Added unit tests for inline `<think>` stream splitting.

## [1.3.5] - 2026-12-19

### Fixed

- Stream errors reporting an upstream provider token failure
  (`401 无效的令牌 (request id: ...)`) are no longer classified as a Harness
  account login failure. They no longer trigger the login dialog or mark the
  user as signed out; the error now explains that the site model upstream
  failed authentication instead.
- Removed `grok-4` from the model catalog: the site's upstream for `grok-4`
  currently returns `401 无效的令牌`, while `grok-4.1` and `grok-4.2` work.
- Site messages such as "1 小时内对话次数过多" now map to `RATE_LIMIT`
  instead of a generic server error.

## [1.3.4] - 2026-12-19

### Fixed

- Anchor prompt budgeting now reserves space for the latest real human
  request before any DSH synthetic context notices (`runtime-context`,
  `skill-catalog`, `time-context`, etc.). Previously, adding a search section
  or large tool/system content could cause the actual user prompt to be
  dropped while keeping only context notices, making models such as gpt-4.1
  reply with a generic "I'm ready, what would you like to do?" greeting.
- Context notices are now length-capped and treated as optional history; the
  final emergency prompt keeps the actual user request instead of the newest
  context notice.
- Added a regression test for long user prompts with context notices and
  search sections.
- Strengthened the final prompt instruction so action requests emit tool
  calls immediately instead of only narrating a plan.

## [1.3.3] - 2026-12-19

### Fixed

- Strip incomplete DSH sandbox escalation fields (`justification` without
  `sandbox_permissions`, or a permission request without a valid reason) from
  tool calls before emitting them to the harness. This fixes gpt-4o and other
  models whose file/terminal tool calls were rejected with
  `invalid escalation: justification is only valid together with
  sandbox_permissions`, preventing writes to requested target directories.
- Added explicit tool-protocol guidance to omit escalation fields on normal
  calls and only pair them on a retry after a sandbox denial.
- Added unit tests for escalation argument normalization.

## [1.3.2] - 2026-12-19

### Added

- Open-source repository packaging: MIT license, Chinese/English READMEs,
  architecture documentation, contributing/security/conduct guides, tests,
  verification script, and GitHub issue/PR/CI templates.

### Changed

- Filtered out unusable site models `deepseek-v3.1` and `sora_image` from the
  catalog; only working models are shown.
- Latest working image model is `gpt-image-2`.
- Package name is now `dsh-llm-julianwl`.

## [1.3.1] - 2026-12-19

### Fixed

- Client UI calls now use absolute `/api/llm-julianwl/*` routes and refresh
  immediately after login/manual refresh.
- Image streaming handles `imageUrl` JSON/array/string forms without duplicate
  Markdown images.
- Already-signed daily check-in responses are treated as success.

## [1.3.0] - 2026-12-19

### Added

- Client login dialog (`shell.overlay`), bottom status bar (`shell.bottom`),
  and **聚联AI 账号** settings section.
- Credential-record persistence for login credentials.
- Account state/login/refresh Host routes.
- Advanced-model and image-model balances plus daily automatic check-in.
- Advanced model labels in the model picker.
- Web-search-only model variants; two-state deep thinking (`off`/`on`).
- Image-generation model support streaming image Markdown.
- Host-side balance updates from stream `userBalance` payloads.

## [1.2.2] - 2026-12-18

### Added

- Desktop path normalization for `~/Desktop`, `/root/Desktop`, and
  `Desktop/...`.
- Automatic materialization of complete HTML/SVG code replies into a real
  local `write` tool call.

### Fixed

- Stronger tool-use guard and fake tool-result suppression for text-protocol
  models.
- Short, code-free search helper summaries and automatic retry when the site
  returns HTTP 400 content-filter errors.

## Earlier versions

- Tool-call JSON repair, on-demand `__tool_help`, server-side session groups,
  and ~100 KB request-body budgeting were added in 1.2.x and earlier.
