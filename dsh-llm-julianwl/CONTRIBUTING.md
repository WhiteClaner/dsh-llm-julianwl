# Contributing

Thanks for considering a contribution to `dsh-llm-julianwl`.

## Before you start

- This is an unofficial provider plugin for DeepSeek Harness. Do not commit
  real account credentials, tokens, phone numbers, personal file paths, or
  captured private conversations.
- For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a
  public issue.
- Please follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Development setup

Requirements:

- Node.js 22 or newer (only for `node --check` and `node:test`; runtime
  dependencies come from DeepSeek Harness)
- A DSH installation for manual end-to-end testing

Run the checks without installing dependencies:

```bash
npm run check
npm test
```

To test inside DSH, install this directory as a local bundle from **Settings →
Plugins** or with `plugin_manager`'s `install_bundle`. The bundle entry is
`cordis.patch.yml` and the client module is `client.js`.

## Project layout

- `lib/index.js` — adapter, model resolution, streaming, host routes, account
  and check-in logic
- `lib/http.js` — site HTTP client and model catalog
- `lib/prompt.js` — prompt construction, tool disclosure, search summaries
- `lib/parser.js` — streaming `<tool_call>` parser and JSON repair
- `client.js` — DSH Web UI plugin (login modal, status bar, settings page)
- `locale/*.json` — plugin metadata (`meta.title`, `meta.description`)
- `tests/` — Node built-in unit tests

## Code style

- ES modules, 2-space indentation, no semicolon-free tricks or formatter
  dependency.
- Keep host and client code browser/host compatible with DSH's Cordis runtime:
  - register resources via `ctx.effect` / `ctx.on`;
  - read configuration through the provided config proxy;
  - render UI text through the client locale service;
  - use existing DSH slots rather than touching another plugin's DOM.
- Avoid adding runtime npm dependencies unless strictly necessary. This plugin
  intentionally relies on DSH-provided peer modules.
- Keep Chinese and English locale descriptions in sync.
- When changing the site API behavior, update `docs/ARCHITECTURE.md` and
  `CHANGELOG.md`.

## Testing provider changes

- Unit tests in `tests/` do not call the live site. Do not add tests that
  require real credentials or network access.
- For manual testing, use a test account and verify:
  1. first-use login dialog when no credentials are stored;
  2. balance/status bar and check-in state;
  3. model catalog (search-only variants, advanced labels, unusable models
     filtered);
  4. a plain chat turn and a tool-calling turn;
  5. image generation with a working image model (this consumes site quota).
- Do not commit temporary probe scripts or downloaded site bundles.

## Pull requests

1. Keep each PR focused on one issue or feature.
2. Update documentation (`README.md`, `README.en.md`, and
   `docs/ARCHITECTURE.md`) when user-visible behavior changes.
3. Add or update tests for parser/prompt/manifest changes.
4. Run `npm run check && npm test` before submitting.
5. Describe what you changed, how you tested it, and any remaining
   limitations.

By contributing, you agree your contributions are licensed under the
repository's [MIT License](LICENSE).
