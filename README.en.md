# dsh-llm-julianwl

English | [简体中文](README.md)

A community plugin that adds **JulianWL (chat.julianwl.com)** chat and image-generation models to [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) as a local agent provider.

> Unofficial community plugin, not affiliated with chat.julianwl.com. The site's API and model catalog may change without notice; use at your own risk.

## Features

- **Model provider**: signs in to the site, fetches its model catalog, and exposes the models in the DSH model picker.
- **Web-search-only variants**: models that support the site's web search are listed only as their search variant (id suffix `@search`); legacy saved base ids still resolve and enable search automatically.
- **Advanced model labels**: advanced-quota models are marked `高级 / 高级模型` with their per-call quota cost.
- **Two-state deep thinking**: the picker exposes only `关闭` (`off`) and `开启` (`on`), mapped to the site's `usingDeepThinking` switch.
- **Unusable model filtering**: models whose upstream channel/model is unavailable are removed from the list (e.g. `sora_image`, `deepseek-v3.1`, and `grok-4` whose upstream token currently fails).
- **Image generation**: working site image models (currently `gpt-image-2`) are listed as `（生图）` models and stream image Markdown into the conversation.
- **First-use login UI**: credentials are stored as a DSH credential record and reloaded automatically after a DSH restart, so you do not need to sign in again on every start. The dialog stays hidden while connected and returns only when authentication actually fails or the account cannot connect. Switch accounts in **Settings → 聚联AI Account**.
- **Bottom status bar**: shows advanced-model balance, image-model balance, online state, today's check-in state, and a manual refresh button.
- **Daily auto check-in**: checks in once per day by Asia/Shanghai date, then refreshes balances; `userBalance` returned by model calls updates the status bar as well.
- **Tool calling & local files**: translates Harness tools to the site's text `<tool_call>` protocol, repairs malformed tool-call JSON, and materializes complete HTML/SVG code replies to the real Windows desktop when the model fails to call tools. Long code/HTML replies stay buffered past the prose-flush threshold so materialization still works. After a real tool result, legitimate "file created / saved" confirmations are accepted as the final answer instead of being mistaken for refusals.
- **Unified reasoning/tool stream parsing**: some models (e.g. `grok-4.1`) emit `<think>...</think>` reasoning inline in the content stream; the adapter splits those blocks into DSH reasoning instead of showing them in the final answer. Protocol tags written inside a tool-call JSON payload (for example when the model edits this plugin's own source or docs) stay literal content, and tool-tag text inside a think block is never executed.
- **Real attachment paths**: uploaded PDF/file/image attachments are resolved to their real local DSH storage paths and included in the prompt, so models can inspect them directly with `pwsh` / `read` / `describe_image` / `capability_request` instead of asking the user for the path or permission. For focused attachment requests the adapter can deterministically emit a `pwsh` + `pypdf` extraction call for PDFs (full text plus heading outline saved under `%TEMP%`) or `describe_image` for images (or enable `pdf-image` first when the tool is not yet present), and it nudges models up to three times if they claim they cannot read local files.
- **Shell path/escape repair**: model-generated `pwsh`/`bash` commands whose JSON escaping turned Windows path segments like `\f` or `\v` into control characters, or turned `\n` inside `python -c` single-quoted strings into raw newlines, are repaired before execution. The prompt also tells models to retry with simpler quoting or another tool instead of claiming they lack file/shell tools.
- **Sandbox argument tolerance**: some models (notably gpt-4o) attach DSH's `justification` escalation field to ordinary write/edit/pwsh calls without `sandbox_permissions`, which DSH rejects with `invalid escalation: justification is only valid together with sandbox_permissions`. The adapter strips incomplete escalation fields before forwarding the call, so normal file/terminal operations run under the session's current sandbox mode; valid paired escalation requests are preserved.
- **Long-prompt budget protection**: anchor prompt budgeting always preserves the latest real user request first; DSH context notices (`runtime-context`, `skill-catalog`, `time-context`, etc.) are length-capped and treated as optional, so they cannot crowd out the user prompt near the site's request-size limit.
- **Content-filter resilience**: uses a short, safe helper summary for site web search and automatically retries without search content if the site still returns HTTP 400.
- **Subagent tools**: passes through `subagent`, `subagent_fork`, `workflow`, and related tools; children inherit the selected model route and thinking switch.

## Requirements

- DeepSeek Harness `^0.3.0-rc.2` (see `engines.dsh` in `package.json`)
- Desktop DSH or a Web Host providing `connection` / `llm` services
- A valid JulianWL account (the site may charge quota; follow its usage rules)

## Installation

### From a local directory (recommended for development)

1. Clone or download this repository:

   ```bash
   git clone https://github.com/WhiteClaner/dsh-llm-julianwl.git
   ```

2. In DSH open **Settings → Plugins** / Plugin Manager, choose **Add plugin** and select this directory; or call `plugin_manager` `install_bundle` with the absolute repository path.
3. Enable the `dsh-llm-julianwl` plugin.
4. Refresh or restart the DSH window so the status bar and login UI load.

### From npm (after publishing)

Once published to npm, install by package name `dsh-llm-julianwl`. If you maintain this plugin in your own repository, update the `homepage` / `repository` / `bugs` URLs in `package.json` first.

## First use and account

1. On first use without stored credentials, DSH shows the **聚联AI 登录** dialog. Enter your site account and password.
2. Credentials are stored in DSH's credential record (`credentials`), so the dialog does not reappear while the connection is healthy.
3. If authentication expires, credentials are missing, or the account cannot connect, the dialog returns. You can also switch accounts or refresh balance/check-in in **Settings → 聚联AI 账号**.
4. Legacy config fields `username`, `password`, and `token` remain supported for backward compatibility; prefer the login dialog to avoid plaintext passwords in profile configuration.

> If your current profile already has valid saved credentials, upgrading will not force you to sign in again.

## Models

- The catalog comes from the site's `/api/models/list` and is normalized:
  - Search-capable models appear only as `<model>@search`;
  - Advanced-quota models include `（高级…）` in the name and `高级模型` in the description;
  - Models that are unusable upstream are filtered out so selecting them does not fail;
  - The currently working image model is `gpt-image-2` (`GPT-image-2（生图）`, 15 drawing quota per call).
- Deep thinking has only two states: `关闭` (`off`) and `开启` (`on`); models without deep thinking ignore `on`.
- Subagents receive `subagent` / `subagent_fork` / `workflow` tools with full schemas and inherit the selected JulianWL model and thinking switch.
- Image models send only the latest human prompt to `/api/chatgpt/chat-process`, stream `![image](url)` into chat, and update the drawing balance.

## How it works

The site exposes a proprietary prompt → NDJSON stream (`/api/chatgpt/chat-process`), not an OpenAI-compatible API. The adapter:

1. Flattens DSH system instructions, tool definitions, and conversation history into prompts the site accepts;
2. Budgets each request under the site's ~100 KB body limit by measuring JSON bytes:
   - regular tools use compact schemas; oversized MCP tools go into a directory queried on demand via `__tool_help`;
   - long tool results are clipped and older history is dropped;
3. Reuses one site conversation group per DSH session and sends incremental messages, re-anchoring every `reanchorEvery` calls;
4. Parses `<tool_call>` blocks from streamed text back into native DSH tool calls and repairs common malformed JSON;
5. Maps failures to DSH error codes (`AUTH`, `QUOTA`, `CONTENT_REFUSED`, etc.).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details and API notes.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `baseURL` | `https://chat.julianwl.com` | Site origin; normally unchanged |
| `username` / `password` / `token` | empty | Legacy account fields; the login dialog can be used instead |
| `enabled` | `true` | Enable or disable this provider |
| `usingNetwork` | `false` | Force site web search on for every model; all chat models then appear only as search variants |
| `deepThinking` | `false` | Default two-state thinking switch (`off`/`on`) |
| `searchHelperModel` | `gpt-5.3-codex-high` | Site model used for the short search helper request (1 quota) |
| `searchCacheMinutes` | `10` | Search result cache window in minutes |
| `maxSearchResults` / `maxSearchResultChars` | `5` / `700` | Number of results / characters per excerpt injected into the prompt |
| `maxSearchSummaryChars` | `1200` | Maximum injected helper summary length |
| `extraSystemPrompt` | empty | Extra instructions appended to the system prompt |
| `requestTimeoutMs` | `600000` | Per-request timeout in milliseconds |
| `maxRequestBytes` | `94000` | Request body byte budget (site limit ~100 KB) |
| `toolPromptBudget` | `50000` | Character budget for the tools section; larger sets use the on-demand directory |
| `maxSystemPromptChars` | `16000` | Maximum DSH system prompt characters included |
| `maxToolResultChars` | `6000` | Maximum characters from one tool result in history |
| `reanchorEvery` | `4` | Model calls per session before rebuilding the site conversation anchor |
| `maxToolHelpRounds` | `3` | Maximum `__tool_help` lookup rounds in one model call |
| `useServerSession` | `true` | Reuse site conversation groups and send incremental messages |
| `advertiseSearchVariants` | `true` | Deprecated; kept for old configs |
| `includeBrokenModels` | `false` | Deprecated; unusable models are always filtered |

## Data and privacy

- The plugin sends account credentials, prompt text, system instruction excerpts, tool schemas, tool result excerpts, conversation summaries, and image prompts to `chat.julianwl.com`.
- Credentials are stored in DSH's credential record where possible; if legacy config fields are used, credentials remain in the profile configuration file.
- The plugin queries account balance and check-in history and performs a daily check-in; these actions may create records on the site.
- The plugin does not add its own telemetry or send data to third-party servers; site-side processing is governed by the site's own rules.

## Limitations

- The site is a proprietary API and may change at any time.
- Tool calling uses a text protocol (`<tool_call>`) because the site does not expose native function calling for these models.
- Very long or tool-heavy sessions still hit the site's context window limits and require periodic re-anchoring.
- The site's content filter is strict; sensitive prompts or search results may return HTTP 400. The plugin retries safely, but success is not guaranteed.
- Image generation consumes the site's drawing quota; `gpt-image-2` was observed to cost 15 drawing quota per call.
- Models that are unavailable upstream are intentionally hidden; only the filtered live model list is offered.

## Development and testing

The project has no runtime npm dependencies (it uses Host modules provided by DSH); tests use only Node.js built-ins:

```bash
npm run check   # syntax and manifest checks
npm test        # node:test unit tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

### Repository layout

```text
.
├── client.js              # DSH Web client: login modal, status bar, settings page
├── cordis.patch.yml       # DSH bundle entry
├── lib/
│   ├── index.js           # provider / adapter / host routes / account & check-in
│   ├── http.js            # site login, catalog, balance, check-in, chat stream
│   ├── prompt.js          # prompt builder, tool disclosure, search summary
│   └── parser.js          # <tool_call> parser and malformed JSON repair
├── locale/                # plugin display metadata (en/zh)
├── docs/                  # architecture notes
├── tests/                 # unit tests
├── scripts/verify.mjs     # manifest and syntax verification
├── icon.svg               # plugin icon
├── README.md / README.en.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── LICENSE
```

## Contributing and license

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) first. Report security issues privately as described in [SECURITY.md](SECURITY.md).

Released under the [MIT License](LICENSE).
