# Security policy

Anysola Code is a coding agent: it reads your files, runs shell commands and talks to a model on your behalf, so we take security reports seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) ("Report a vulnerability" on the Security tab).

Include the affected version, your OS (desktop app or VS Code extension), steps to reproduce and the impact you expect. We aim to acknowledge reports within a few days and will credit you in the advisory and release notes unless you prefer otherwise.

## Supported versions

Security fixes are made on the latest release. The desktop app and the VS Code extension update themselves; check `CHANGELOG.md` for what each release fixes.

## Scope notes

- Permission rules use "last match wins", and a project can never lift a user `deny`. Hooks and project config can only tighten permissions.
- A project's hooks, MCP servers, formatters, permission rules, remote instructions and language servers stay inactive until you approve that project.
- A project's config cannot read your environment or files outside the project (`{env:…}` and `{file:…}` expand only in your own config).
- The Linux shell sandbox (`bwrap`) is experimental and off by default. Reports about it are welcome, but do not rely on it as a security boundary yet.

Published advisories are listed on the [Security tab](../../security/advisories).
