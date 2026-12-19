# Changelog

All notable changes to this project are documented in this file. The project
follows a lightweight versioned changelog; versions are also the plugin's
`package.json` version.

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
