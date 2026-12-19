# Security policy

## Supported versions

The latest released version (currently `1.3.x`) receives security fixes.

## Reporting a vulnerability

Please **do not open a public GitHub issue** for security vulnerabilities or for
leaks of credentials, tokens, phone numbers, or private conversation data.

Instead, use GitHub's private vulnerability reporting / Security advisory
feature on the repository (Security → Report a vulnerability). Include:

- affected version;
- steps to reproduce or a minimal proof of concept;
- potential impact;
- any suggested fix, if you have one.

Please allow reasonable time for a response before public disclosure.

## What this plugin stores and sends

- The plugin sends requests and tool metadata to `https://chat.julianwl.com`
  using the configured account.
- Login credentials are ideally stored in DSH's credential record
  (`credentials`). For backward compatibility, the plugin also accepts
  `username`, `password`, and `token` fields in its config; if used, those
  values live in the profile's `cordis.patch.yml` in plaintext.
- Balance and daily check-in endpoints are called with the same account.
- The plugin does not intentionally add telemetry or upload data to any
  third-party service.

## Safe disclosure checklist

Before sharing logs, screenshots, session exports, or issue reports:

- remove account names, phone numbers, email addresses, passwords, and tokens;
- remove Authorization headers and cookies;
- remove personal file paths and private conversation content;
- redact any `userBalance` values or other account-specific data you consider
  private.
