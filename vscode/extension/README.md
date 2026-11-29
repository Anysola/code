# Anysola Code

Anysola Code, the coding agent, in VS Code.

It is the same agent as the Anysola Code desktop app, with VS Code's own UI: only the chat is a panel. VS Code keeps its own data in `~/.anysola-vscode`, so sign in once in VS Code; your personal config from the desktop app (settings, `AGENTS.md`, agents, commands, skills) is copied there on first start. Open it from the button in the editor title bar, the status bar, or the Command Palette (`Anysola Code: Open`, `Ctrl+Esc` / `Cmd+Esc`).

## Getting started

1. Install the extension and open a folder you trust.
2. Run `Anysola Code: Open` and sign in with your Anysola account.
3. Ask for what you want done. Files the agent changes open in the editor, and links it shows open in your browser.

## What is where

- **Chat:** the side bar on the right (`Ctrl+Esc`). Its `...` menu has Account and Usage (plan, 5-hour and weekly limits, Code packs, saved resets, devices), Settings, Open Config, Open Personal Instructions, Manage Saved Permissions and Open in New Tab. A project's hooks, MCP servers, formatters and rules wait in a card in the chat until you allow them.
- **Sessions** and **MCP Servers** views in the activity bar. Sessions can be renamed or deleted from the row; MCP servers can be enabled, disabled, retried and signed in or out.
- **Settings** (`Anysola Code` in VS Code's Settings): `anysola.defaultMode`, `anysola.defaultModel`, `anysola.attachEditorContext`, `anysola.notifyWhenDone`.
- **Config:** `Anysola Code: Open Config` opens `~/.anysola-vscode/config.json` with completion and hover for permissions, MCP, hooks, models, agents, instructions, formatters, LSP and the sandbox. Saving it is enough.
- **Changes** the agent makes are in your files: use Source Control to review them.

## Commands

- `Anysola Code: Open` shows the chat.
- `Anysola Code: Open in New Tab` opens the chat in an editor tab.
- `Anysola Code: Account and Usage`, `Open Config`, `Open Personal Instructions`, `Manage Saved Permissions`, `Delete All Sessions`, `Settings`.
- `Anysola Code: Restart` restarts the agent process; `Anysola Code: Show Log` shows the extension's output.

## Requirements

- VS Code 1.110 or newer, with the workspace trusted.
- Windows x64, Linux x64 or Linux arm64.
- An Anysola account.

More at [www.anysola.com](https://www.anysola.com). Source: [github.com/Anysola/code](https://github.com/Anysola/code) (MIT).
