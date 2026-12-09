# Anysola Code

Anysola Code, the coding agent, in VS Code.

It is the same agent as the Anysola Code desktop app, with VS Code's own UI: only the chat is a panel. VS Code keeps its own data in `~/.anysola-vscode`, so sign in once in VS Code; your personal config from the desktop app (settings, `AGENTS.md`, agents, commands, skills) is copied there on first start. Open it from the button in the editor title bar, the status bar, or the Command Palette (`Anysola Code: Open`, `Ctrl+Esc` on Linux, `Ctrl+Shift+Q` on Windows).

![The agent asks before editing a test file; the change is open in VS Code's diff with Accept and Reject in the title bar](readme/review-in-diff.png)

## Getting started

1. Install the extension and open a folder you trust.
2. Run `Anysola Code: Open` and sign in with your Anysola account.
3. Ask for what you want done. The agent edits the files in your folder in place, so the editors show its changes; an edit that asks first opens in VS Code's diff with Accept and Reject. When it edits a file you have open, the agent sees the errors and warnings VS Code shows for it, from your own language extensions, without a language server on your `PATH`. Links it shows open in your browser.

![A finished turn: two files edited, the tests run, and a summary next to the changed file](readme/finished-turn.png)

## What is where

- **Chat:** the side bar on the right (`Ctrl+Esc` on Linux, `Ctrl+Shift+Q` on Windows). Its `...` menu has Account and Usage (plan, 5-hour and weekly limits, Code packs, saved resets, devices), Settings, Open Config, Open Personal Instructions, Manage Saved Permissions and Open in New Tab. A project's hooks, MCP servers, formatters and rules wait in a card in the chat until you allow them.
- **Sessions** and **MCP Servers** views in the activity bar. Sessions can be renamed, exported or deleted from the row, and imported from the view's title; MCP servers can be enabled, disabled, retried and signed in or out.
- **Settings** (`Anysola Code` in VS Code's Settings): `anysola.defaultMode`, `anysola.defaultModel`, `anysola.attachEditorContext`, `anysola.notifyWhenDone`, `anysola.notifyWhenWaiting`.
- **Config:** `Anysola Code: Open Config` opens `~/.anysola-vscode/config.json` with completion and hover for permissions, MCP, hooks, models, agents, instructions, formatters, LSP and the sandbox. Saving it is enough.
- **Changes** the agent makes are in your files: use Source Control to review them.

![Account and Usage: plan, 5-hour and weekly limits, saved resets and signed-in devices](readme/account-usage.png)

## Commands

- `Anysola Code: Open` shows the chat.
- `Anysola Code: Open in New Tab` opens the chat in an editor tab.
- `Anysola Code: Add to Chat` (right-click a file or folder in the Explorer or an editor tab) mentions it in the message box. You can also drag files from the Explorer onto the chat.
- `Anysola Code: Account and Usage`, `Open Config`, `Open Personal Instructions`, `Manage Saved Permissions`, `Delete All Sessions`, `Settings`.
- `Anysola Code: Reconnect to the Agent` connects this window to the agent again (it starts one if none runs; other windows and running sessions are not stopped); `Anysola Code: Show Log` shows the extension's output.

## Requirements

- VS Code 1.106 or newer, with the workspace trusted.
- Windows x64, Linux x64 or Linux arm64.
- An Anysola account with a Pro or Team plan, or a Code pack (its code alone signs in, no account). Anysola Code does not run on a free account without a pack.

More at [www.anysola.com](https://www.anysola.com). Source: [github.com/Anysola/code](https://github.com/Anysola/code) (MIT).
