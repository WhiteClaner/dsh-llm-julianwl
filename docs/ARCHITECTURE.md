# Architecture

This plugin has two runtime halves:

- **Host plugin** (`lib/index.js`, `lib/http.js`, `lib/prompt.js`, `lib/parser.js`) implements a DSH `LlmAdapter`, registers host HTTP routes for the client UI, and runs account / balance / check-in work.
- **Client plugin** (`client.js`) is a DSH Web client module that registers a login overlay, a bottom status bar, and an account settings section.

## Request lifecycle

1. DSH resolves a model through `resolveModel()` and streams a completion through `stream()`.
2. `JulianClient` logs in to `/api/auth/login` (token cached in memory and refreshed on HTTP 401), then loads `/api/models/list`.
3. Image models (`deductType === 3` / `gpt-image-*`) use `streamImage()`: only the latest human prompt is sent to `/api/chatgpt/chat-process`, and the resulting text/`imageUrl` is streamed back as Markdown.
4. Chat models build a prompt with `buildAnchorPrompt()` on the first call of a session. The prompt contains:
   - a short header,
   - the DSH system instructions (capped by `maxSystemPromptChars`),
   - compact tool descriptions or a tool directory with on-demand `__tool_help` lookup,
   - the tool-calling protocol,
   - the local environment note with the real desktop path,
   - optional site web-search results,
   - rendered conversation messages.
5. `measureBody()` measures the actual JSON request body bytes. The prompt is trimmed under `maxRequestBytes` (default 94,000 bytes) because the site rejects bodies over roughly 100 KB with HTTP 500.
6. Subsequent calls in the same DSH session reuse the site conversation group and send a delta prompt with only new messages. `reanchorEvery` forces a fresh anchor; the group is deleted when the turn ends with plain text, is replaced, is evicted, or the plugin unloads.
7. The site NDJSON stream is scanned for text/content deltas and final metadata. The unified `StreamingContentParser` separates `<think>...</think>` reasoning outside tool calls, parses `<tool_call>` blocks incrementally, and keeps protocol tags literal when they appear inside tool JSON payloads (for example a model editing this plugin's own files). Malformed JSON is repaired by `repairMalformedJson`, and parsed calls are emitted as DSH tool-call blocks. Tool tags inside a reasoning block are never executed as calls.

## Text tool-calling protocol

Because the site does not expose native function calling, tools are described in the prompt and invoked with:

```xml
<tool_call>{"name":"tool_name","arguments":{...}}</tool_call>
```

The parser supports:

- incremental streaming (partial tags and JSON across chunks);
- fenced or untagged JSON fallback calls for models that omit tags;
- malformed JSON repair: unescaped quotes inside strings, raw Windows backslashes, raw newlines, trailing commas, and missing closing quotes in common cases;
- `__tool_help` as an internal pseudo-tool to fetch omitted tool schemas.

For local-file requests (including any user message carrying a file attachment, or analysis/reading verbs such as 分析/读取/总结), a tool-use guard buffers short code-only replies. Long code blocks and HTML/SVG artifacts stay buffered past the prose-flush threshold so the guard can still act on them. If a model claims it saved a file, says it cannot access local files or lacks pwsh/read tools, emits a canned generic refusal, or emits complete HTML/SVG without calling a tool, the adapter extracts the artifact, normalizes fake Linux paths (`~/Desktop`, `/root/Desktop`) to the real Windows desktop, and emits a real `write` tool call. For attachment requests it instead sends up to three corrective nudges containing the real local path and a copy-ready `<tool_call>` example (PowerShell single-quoted forward-slash path, `pypdf` for PDFs, `describe_image` for images); if the model still refuses (or a prior tool call failed without a usable result), the adapter deterministically emits a verified local call itself — `pwsh` + `pypdf` extraction (full text saved to `%TEMP%/dsh-julianwl-attachment-<hash>.txt`, preview returned), `describe_image` for images when available, or `capability_request` (`pdf-image`) otherwise. Once a usable tool result exists, only genuine no-tool/refusal replies are answered with a post-tool nudge instructing the model to answer from the existing result; a legitimate "file created/saved" confirmation is accepted as the final answer. The prompt also pins a `[User attachments — real local files on this machine]` section plus a final reminder, reframes tool use as a plain-text markup protocol (no native function calling needed), forces full anchor prompts on every step of an attachment-focused request instead of delta-only continuation, and skips site web search for attachment-focused requests without a web intent. Guard heuristics live in pure `lib/guard.js` with dedicated tests.

## Model catalog

`lib/http.js` reads `modelMaps["1"]` from `/api/models/list`, attaches `__modelType: 1`, and filters models known to be unusable upstream (`UNUSABLE_SITE_MODELS`). `listModels()` then:

- marks models with `deductType === 2` as advanced (`（高级…）`, `高级模型`);
- lists search-capable models (`isNetworkSearch` or global `usingNetwork`) only as `<model>@search`;
- lists image models (`deductType === 3` / `gpt-image-*`) as `（生图）` models.

`resolveModel()` accepts both `@search` ids and legacy base ids; legacy base ids for search-capable models resolve/run as search enabled. Thinking efforts are limited to `off` and `on`; legacy `low`/`medium`/`high` values are normalized to `on`.

## Site web search

The site's own `usingNetwork` search is unreliable for long prompts and can trigger content moderation. The adapter instead:

1. extracts only the latest human message (`source.kind === 'user'`) and current date context;
2. sends a short helper request to `searchHelperModel` (default `gpt-5.3-codex-high`, 1 quota) with `usingNetwork: true`;
3. asks for a short facts-only summary without code blocks or assistant-style refusals;
4. strips fenced code blocks, caps the summary, and injects a compact source list into the main prompt;
5. caches results by query/date;
6. if the main request still returns HTTP 400 content-filter errors, retries once on a fresh group without injected search content and instructs the model to use local `web_search` / `web_fetch`.

## Account, balance, and check-in

Host-side account state lives in `apply()` in `lib/index.js`:

- Credentials are read from the configured account or from the DSH credential record (`credentialKey('llm-julianwl', 'account')` as a `grant` record).
- `initAccount()` logs in, fetches `/api/balance/query`, and runs the daily check-in.
- `/api/signin/signinLog` is checked first. If today (Asia/Shanghai) is not signed, `/api/signin/sign` is called once, then balance is refreshed. A "already signed" 400 response is treated as success.
- Model/image streams may include a `userBalance` object; it updates the cached balance immediately.
- A 60-second timer keeps balance fresh and retries check-in/login when appropriate. Authentication errors set `needsLogin` so the client login dialog appears; network failures set `offline` without forcing a login when credentials exist.

Host routes are registered through `ctx.connection.fetch`:

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/llm-julianwl/state` | GET | Account, balance, check-in, and error state |
| `/api/llm-julianwl/login` | POST | Validate and save a username/password |
| `/api/llm-julianwl/refresh` | POST | Refresh balance and run check-in |

The client polls `/api/llm-julianwl/state`, renders the modal/status bar/settings section, and dispatches refresh events after login or manual refresh. Credentials are saved via `ctx.credentials.modifyRecord`.

## Site endpoints used

These are unofficial endpoints observed from the site's Web client:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/auth/login` | Returns bearer token |
| `GET /api/models/list` | Chat/image model catalog |
| `POST /api/group/create`, `POST /api/group/del` | Temporary site conversation groups |
| `POST /api/chatgpt/chat-process` | NDJSON chat/image stream |
| `GET /api/balance/query` | Account balances (`model3Count`, `model4Count`, `drawMjCount`) |
| `GET /api/signin/signinLog` | Daily check-in history |
| `POST /api/signin/sign` | Daily check-in |

All requests use the site's required headers and Bearer authentication. Endpoint behavior may change without notice.

## Failure mapping

`mapFailureCode()` maps site messages and HTTP statuses to DSH codes: `SERVER`, `AUTH`, `QUOTA`, `RATE_LIMIT`, `MODEL_UNSUPPORTED`, `TIMEOUT`, `CONTEXT_WINDOW_EXCEEDED`, `CONTENT_REFUSED`, and fallback `SERVER`. Auth or missing-credential failures also notify the account UI via `onAuthIssue`.
