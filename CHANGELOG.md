# Changelog

Anysola Code releases, newest first. OpenCode's changelog up to 2.2.5 is in
[UPSTREAM-CHANGELOG.md](https://github.com/Anysola/code/blob/legacy-0.5/UPSTREAM-CHANGELOG.md) on the `legacy-0.5`
branch.

## 1.12.0

- **Go on with credits when a limit is full:** if your account has loaded credits, the "limit reached" line offers to
  turn them on, and says why when they can't pay. A line over the message box shows while they pay. They cost the
  model's price plus 15%, are off until you turn them on, and are no option on a trial. Settings, Usage has the switch
  while they are on or a limit is full; Billing on the web always has it, with the monthly cap. A session's budget
  counts the plan's use alone, not credits. Desktop and VS Code.
- **A full limit is read again** when you come back to the app and when the limit resets, so the message box opens
  without a restart. Desktop and VS Code.

## 1.11.4

- **The header no longer runs into itself:** the session's name, the branch and the buttons keep apart at every window
  width; with less room the labels shorten first.
- **A reply keeps its beginning:** opening another session while a reply is being written, then coming back, shows it
  from the start. Clicking the session that is already open reads it again without blanking it.
- **Plan shows only when the session is in Plan:** if switching the mode fails, the picker goes back, and "Build this
  plan" doesn't send. Desktop and VS Code.
- **`/compact` during a turn says to wait** instead of showing an error over the turn that goes on. Desktop and VS Code.
- **An update set to install after the running turn stays set** when the app checks for updates meanwhile, and Settings
  says it is waiting.
- **Deleted sessions stay gone:** they no longer show again for a moment while their worktree is removed, and a delete
  no longer closes a different session you opened meanwhile.
- **Smaller fixes on desktop:** a new session in a folder whose worktree session was open shows its branch; a
  subagent's sheet closes when you change sessions and hears that it was stopped; a picked answer survives Tab; text
  can be dragged into the message box; Enter that ends an IME composition doesn't send; a diff's colours reach the end
  of long lines; the model menu stays on its button; "Reconnecting" ends when the reply starts with a tool; the context
  meter follows its setting; an account error shows once; dates in the session list are local.

## 1.11.3

- **A plan bought in the browser shows at once:** desktop and VS Code read the account again when you come back to the
  window, so the "runs on a Pro or Team plan" note goes without a restart.
- **Desktop says why sending won't work without a plan:** the reason and "See plans" now show over the message box too.
- **Sessions follow a replaced model:** a session, default or subagent set to a model that a newer one replaced (Sonnet
  5.5 by Sonnet 5.6) goes on with the newer one instead of asking you to pick again.

## 1.11.2

- **Linux sandbox closes local display and bus sockets:** on Linux 6.12 and later, a sandboxed command can no longer
  connect to abstract sockets outside the sandbox, such as an X11 display opened to every local client
  (`xhost +local:`) or an abstract D-Bus session bus, even with the network on. Sockets the command opens itself
  still work. On older kernels, with Landlock off, or with a setuid bubblewrap these stay reachable unless
  `"network": false`.

## 1.11.1

- **Approved changes land where you approved them:** an edit, write or notebook change is written only if its file
  still resolves to the path you were shown; if the path is swapped for a link elsewhere while the approval waits,
  the change is refused.
- **Linux sandbox keeps the display out:** commands in the sandbox no longer get `DISPLAY`, `WAYLAND_DISPLAY`,
  `XAUTHORITY` or the X11 cookie file.
- **A repository's `core.fsmonitor` no longer runs:** the app's own git calls (project, review, snapshots,
  worktrees) turn it off, so opening a repository can't start a program it names.

## 1.11.0

- **Open in Code from Chat:** "Open in Code" in Anysola Chat now opens the desktop app (Windows and Linux register
  the `anysola-code://` link; an open app takes it, a closed one starts with it). The app shows the conversation's
  title and files and asks where they go: a new folder, named from the title, or a folder you pick. Nothing is
  written before you confirm, nothing is overwritten (a taken name gets a number), and the conversation is saved as
  `CHAT.md`. A new session then opens in that folder, in its main folder rather than a worktree, with a draft that
  points at `CHAT.md`; you send it yourself. Only links to Anysola Chat's own hand-off address are accepted; a
  file name the agent would load as instructions or settings (`AGENTS.md`, `opencode.json`, a dot file) is saved
  with a leading `_`, and nothing in a hand-off changes permissions, modes, hooks or trust. The dialog shows
  which Chat account made the link and warns to open only hand-offs you started yourself.

## 1.10.1

- **Pro sizes by name:** the desktop app and the VS Code panel show your plan as Pro, Pro 5x or Pro 10x.
- **Times read the same everywhere:** remaining and elapsed times read 2h 40m, 4d 7h, 12m, in the desktop app and
  the VS Code panel alike.

## 1.10.0

- **Code runs on a Pro or Team plan:** Code packs and signing in with a pack code are gone. The sign-in screen
  (desktop and VS Code) signs in with your Anysola account only, and a Free account sees a link to the plans instead
  of a pack offer.

## 1.9.2

- **Thinking shows as it starts:** the status says "Thinking" the moment the model starts to reason, instead of
  "Working" until its summary arrives (desktop and VS Code).
- **VS Code panel fits narrow side bars:** the mode menu stays inside the panel and shows each mode's full
  description; in a very narrow panel the model picker becomes an icon, the `/` button and the context number step
  aside, and long menu rows wrap instead of being cut.

## 1.9.1

- **Long Haiku sessions compact sooner:** a Haiku session now compacts well before its prompt reaches the larger
  price tier for long prompts, so a long chat stays in the cheaper range. The summary still keeps what it did.
- **Sonnet and Opus keep their cache for an hour:** coming back after a break no longer pays for the whole
  conversation again, and a long pause costs less than it did.

## 1.9.0

- **Sign in with a pack code:** a Code pack works with its code alone, no Anysola account. The sign-in screen (desktop
  and VS Code) asks for the code and agreement to the Terms and Privacy Policy; Settings and the VS Code account
  page add more codes, and a used-up pack offers "Add a code". Subscribers still use **Sign in with Anysola**.

## 1.8.9

- **Packs and codes on their own page:** an account that runs on Code packs is sent to code.anysola.com to redeem a
  code and see its packs; Settings and the VS Code account page show one "Your packs" link instead of the account
  and billing links of the rest of Anysola, and a used-up pack offers only "Get or redeem a pack".

## 1.8.8

- **Code packs in credits:** a Code pack the gateway counts in credits is shown as credits ("412M of 500M credits
  left") in the sidebar, Settings and the VS Code panel; a pack counted in tokens reads as before.
- **A pack holder isn't called Free:** a free account running on a Code pack reads "Code pack" where the plan is
  named (sidebar, Settings, the VS Code account page), and "Free" again once the pack is used up.
- **Windows hooks:** a job a hook starts in the background ends with the hook's run (interrupt, timeout, session
  end) instead of staying behind.

## 1.8.7

- **Saved resets:** Settings lists and counts every saved reset you hold. When the one **Use a reset** would spend
  would change nothing now (nothing to clear yet, or a 5-hour reset while your weekly limit is full), the reason
  shows in place of the button and the reset is kept.

## 1.8.6

VS Code only: the desktop app is not updated to this version.

- **VS Code: Problems after edits:** the wait for the Problems VS Code shows after an edit learns faster and is no longer
  stretched by a single slow update.

## 1.8.5

VS Code only: the desktop app is not updated to this version.

- **VS Code: Problems after edits:** when the agent edits a file you have open, it sees the errors and warnings VS
  Code shows for it, from your own language extensions; a language server on `PATH` is no longer needed for that. The
  agent never opens a file to check it.
- **Diagnostics text:** a diagnostic's message or file name can no longer add lines of its own to what the agent
  sees (line separators and control characters are cut or flattened).
- **Marketplace page:** screenshots, a dark banner and an issues link.

## 1.8.4 (2026-11-30)

VS Code only: the desktop app is unchanged.

- **VS Code: images:** paste one (`Ctrl+V`), drop an image file on the message box, or pick files with **+ ›
  Attach image…**. They show as thumbnails you can remove, stay while the chat is hidden, come back to the box when
  a message doesn't go, and show in the conversation (click to enlarge). The box says when the chosen model can't
  read images.
- **VS Code: files into the chat:** **Add to Chat** on files and folders in the Explorer and on editor tabs, or drag
  them onto the chat with `Shift`. A file outside the folder or one that may hold secrets is asked about first.
- **VS Code: your messages:** hover a message to copy it, edit it and send it again, or rewind to before it (the
  files those turns changed are put back and its text returns to the box; **Redo** undoes the rewind). **Try again**
  after a failed turn, **Copy reply** under each answer, **Build this plan** after a plan, and `↑`/`↓` in an empty
  box bring back earlier messages.
- **VS Code: queued messages:** **Send now** hands one to the running turn; after a stop or a failure the queue says
  it wasn't sent and **Send all** runs it (before, it waited with no way to run it). **Remove** drops one.
- **VS Code: the `/` menu** has `/undo`, `/redo`, `/retry`, `/new`, `/plan`, `/build`, `/btw <question>` (a side
  question whose answer stays out of the conversation) and `/memory <note>` (adds a line to the folder's or your
  personal `AGENTS.md`).
- **VS Code: more of the session in view:** how full the context is (click at 80% or more to compact), the agent's
  task list, background commands with **Stop**, why a turn stopped at a budget, and **Jump to latest** when you
  scrolled up. The chat's menu and the Sessions view can rename, export and import sessions.

## 1.8.3 (2026-11-30)

- **A project's config no longer reads your files or environment:** in a project's `anysola.json` (one a cloned
  repository can bring), `{env:…}` is left as written and `{file:…}` reads only files inside the project. Before,
  such a config could put any of your files under your home folder, or an environment variable such as an API
  key, into an agent's description, which goes to the model with every request. Your own config
  (`~/.anysola/config.json`) reads both as before; move a value a project needs there.
- **VS Code on Linux:** the agent no longer turns away a VS Code whose processes can't be inspected (a sandboxed
  editor helper); commands the shell sandbox runs are still never served.

## 1.8.2 (2026-11-30)

- **VS Code: what you type stays:** `Alt+K` adds the selection where the cursor is instead of replacing the
  message being written; a message that could not be sent comes back only into an empty box (otherwise a note
  offers it, and "Restore" puts it in front of what you typed since) while the chat is open; a queued message's
  "Edit" no longer wipes the box. A restored side-bar chat no longer takes the cursor when VS Code starts.
- **VS Code: the chat says why it can't send:** at a limit (with the reset time and "Use a saved reset"), without a
  plan or Code pack ("Redeem a code"), with a model the plan lacks ("Choose another model"), offline ("Retry") or
  signed out; the message box warns when a Code pack runs low.
- **VS Code: the message box has the focus** when the chat is opened by its shortcut, a command or "New session";
  opening a session from the Sessions view or a notification while the chat loads opens that session.
- **VS Code: Stop and Send do what they say:** a failed stop no longer leaves the button disabled, Stop works while
  the first message is still starting the session, a second Enter then is not lost, and with text in the box
  during a turn the button queues it. Signing out says so first when a session runs, and a failed sign-out says
  why. High contrast themes show focus and borders, and diff lines keep their + and −.
- **VS Code: `Ctrl+Esc` on Windows:** it is the Start menu there and never reached VS Code; Windows now opens the
  chat with `Ctrl+Shift+Q` (Linux keeps `Ctrl+Esc`). The Marketplace page now names the right minimum VS Code
  version (1.106) and the plan needed (Pro, Team or a Code pack).
- **VS Code: one "finished" notification:** the agent's own notification no longer shows beside the extension's;
  `anysola.notifyWhenDone` decides, and "Open" goes to the session. A session that waits for your answer (a
  permission, a question, a form, a trust card) while VS Code is in the background now shows a notification of
  its own; the new `anysola.notifyWhenWaiting` (on by default) turns it off.
- **VS Code: windows agree:** renaming or deleting sessions, and signing in or out, in one window updates the
  others (the Sessions view, the chat) at once; the views say why they are empty (no folder, agent starting or
  stopped, signed out) and show an error instead of an empty list.
- **VS Code: the chat page asks the agent only for what it uses**, and always works in the open folder; an answer
  too large to send fails that one command instead of cutting the window's connection; more secret files
  (`.envrc`, `.git-credentials`, kubeconfig, keystores, Terraform state and variables, ...) are never attached
  on their own.

## 1.8.1 (2026-11-30)

- **VS Code: a sandboxed command can't connect to the agent:** with the shell sandbox on (Linux), the VS Code
  extension's agent serves no connection from a sandboxed command, whatever it knows; before, one that got hold of
  the connection key could open an unsandboxed terminal through it. The agent's tools, the files it loads
  (instructions, skills, agents, commands) and `{file:…}` in a config never read or change that key
  (`~/.anysola-vscode/host.json`), also through a link to it, whatever the permission rules say.
- **Shell sandbox: no way out through the user's services:** sandboxed commands no longer see the user's runtime
  folder (`$XDG_RUNTIME_DIR`: systemd's user manager and D-Bus, through which `systemd-run --user` started anything
  outside the sandbox) or the Docker, Podman and containerd sockets. The sandbox stays experimental and off by
  default.
- **VS Code: the connection key never goes over the connection:** the extension and its agent now each prove they
  know the key without sending it, so a stale connection name re-created by another user of the computer learns
  nothing. The 1.8.0 agent and the 1.8.1 extension do not talk to each other: after the update, a window waits
  until the old agent stops (about 30 seconds after its last window closes or reloads) and says so in the chat.
- **VS Code: starts after an update:** a window that found the old agent still shutting down gave up after 20
  seconds ("Anysola Code stopped"); it now tries again until the old one is gone. An agent that can't start
  says why in the extension's log.
- **VS Code on older Linux:** the extension's agent now runs on glibc 2.28 and later (RHEL 8 and 9, Debian 11,
  Ubuntu 20.04, Amazon Linux 2023), where the extension runs on a Remote-SSH server too; 1.8.0's needed 2.35.
- **VS Code: the desktop config is imported on the first start even when two windows start together:** one of
  them could skip the import for good.

## 1.8.0 (2026-11-29)

- **Anysola Code for VS Code:** an extension that runs the agent inside VS Code. The Anysola icon in the activity
  bar lists this folder's sessions; the chat opens in the side bar on the right (also `Ctrl+Esc`, the editor's
  title button and the status bar), in VS Code's own theme and fonts. The open file and selection go along as
  context (`Alt+K` adds a selection), `@` adds files and `/` runs commands, and the model, effort and mode sit
  under the message box. The agent edits the folder in place, so the editors show its changes; an edit that asks
  first opens in VS Code's diff with Accept and Reject. The extension is VS Code's own UI except the chat panel:
  the settings (default mode, default model, editor context, a notification when a session finishes) are in VS
  Code's Settings; "Open Config" and "Open Personal Instructions" open the agent's files, and the config has a JSON
  schema (completion, hover) for permissions, MCP, hooks, models, agents, instructions, formatters, LSP and the
  sandbox; the activity bar has a second view, "MCP Servers", with Enable, Disable, Retry, Sign in and Sign out;
  "Account and Usage" in the chat shows the plan, the 5-hour and weekly limits, Code packs, saved resets and
  devices (a free account sees only its packs); "Manage Saved Permissions" forgets saved answers; a project's
  hooks, MCP servers, formatters and rules wait in a card in the chat until you allow them; sessions can be
  renamed and deleted from the Sessions view, and "Delete All Sessions" clears them. Review is not in the
  extension: the agent edits in place, so Source Control shows the changes. Nothing starts at activation: the
  agent starts when the chat or a view is first shown, and a hidden chat is not kept in memory. The extension keeps its own data in `~/.anysola-vscode`: sign in once; your personal
  config, instructions, agents, commands and skills are copied from the desktop app on the first start. It does
  not run in Restricted Mode. Install it from the VS Code Marketplace or Open VSX ("Anysola Code"), or from this
  release's `.vsix` (Windows x64, Linux x64 and arm64).
- **Neither app's agent rewrites the other's files without asking:** the desktop app and the extension each ask
  before an edit to the other's config, instructions, preferences, database or definitions, as they do for their
  own; with the shell sandbox on, both data folders stay read-only to commands even when the writable folder holds
  them.
- **Review keeps every file a step changed:** a capture that lost git's index lock to another one (Review
  refreshing while the agent worked) dropped that step's files from Review and from "put back"; captures now take
  turns.
## 1.7.1 (2026-11-29)

- **Free accounts see Code packs only:** Anysola Code no longer has a free tier. An account on the free plan
  runs Code only on a Code pack (from a gift), and the app now shows only that: the 5-hour and weekly limits,
  saved resets, promotions and session budgets are gone for it, in Settings → Usage, the sidebar and the
  message box. With no pack, Usage and the sidebar say "Anysola Code runs on a Pro plan or a Code pack." with
  "See plans" and "Redeem a code". Pro and Team look the same as before, packs included.

## 1.7.0 (2026-11-29)

- **A refused account is not a lost sign-in:** when Anysola says no to this account (Code is paused, the plan
  doesn't include it, the model isn't in your plan), the turn now fails with the reason Anysola gave and you stay
  signed in, instead of "Your sign-in has expired" and a forced sign-in. Only a rejected sign-in asks you to sign
  in again. Nothing is retried.
- **Code packs are shown:** if you hold a Code pack, Settings → Usage lists each one with a meter, "412M of 500M
  tokens left", the date it ends and the models it covers, and the sidebar shows what is left under the two
  windows. The numbers follow every request a pack pays, without waiting for the next refresh. While a pack has
  tokens left, a full 5-hour or weekly limit no longer shuts the message box (a failed turn still says why it
  failed). Nothing changes without a pack.

## 1.6.1 (2026-11-29)

- **A declined answer is said, not swallowed:** when the model's safety checks decline a request, the turn fails
  with a line naming the model, the reason it gave (cybersecurity, biology, AI model development, the usage
  policy, reasoning extraction) and what you can do, instead of an empty reply. What it wrote before declining
  is dropped, a tool call it had not started never runs (one already running is stopped and keeps its result), and
  nothing is retried.
- **A declined message is not sent again:** it stays in the conversation, marked "Declined by the model · not sent
  again", and later requests leave it and its empty reply out, so one refusal no longer makes every later answer
  come back empty. This also frees sessions that got stuck this way in earlier versions, unless an earlier version
  answered after it with signed reasoning (that answer keeps the history it was written with). Edit the message to
  send it reworded, or start a new session if it keeps happening. If your message arrives when the conversation is
  due for automatic compaction and the summary is declined, the summary is asked once more without it; a summary
  written in a turn that ends declined goes with the message. A refusal later in a turn keeps the turn's earlier
  steps.
- **Other calls the model declines fail plainly too:** a declined `/compact` or automatic compaction changes
  nothing (a partial summary is never used, and `/compact` is asked once); a declined title leaves the session's
  title as it is; a declined side question says so without offering to ask again; a declined subagent fails with
  the same line, which its parent's tool result carries; a declined goal review pauses the goal and says why.

## 1.6.0 (2026-11-28)

- **Four more hook events, in Claude Code's format:** `SubagentStop` (keeps a subagent going like `Stop`, same
  cap of 8 rounds in a row without a tool call; matcher is the subagent's type; payload `agent_id`, `agent_type`, `stop_hook_active`,
  `last_assistant_message`), `PreCompact` (matcher `manual` or `auto`; may block `/compact`, never an automatic
  compaction, where a block is shown as a notice), `Notification` (matcher `permission_prompt` or `question`; runs
  alongside the ask without delaying or answering it) and `SessionEnd` (when the app closes, signs in or out, or a
  session is deleted, once nothing can refuse the delete; reason `other`; all SessionEnd hooks share 1.5 seconds,
  then each hook's process group is ended: on Linux and macOS with its `&` jobs and double forks, not a process
  that left the group with `setsid`; on Windows its process tree, and anything else it started only at app exit).
  The app's exit
  waits that much longer for them. A tool hook's `continue: false` in a subagent now also skips its stop hooks.
- **Project hooks approved before 1.6 are asked about again when they configure one of the new events**: 1.5
  ignored those events, so its approval never covered them. Until you approve the file again, none of its hooks
  run (its `PreToolUse` guards included), as for any project hook file that changed. The approval card and
  Settings › Hooks say so and mark the hooks at the new moments.
- **Notebooks:** reading an `.ipynb` file shows its cells (index, id, type, source, shortened text outputs, image
  placeholders) instead of raw JSON. New `notebook` tool (`NotebookEdit` to hooks, with `file_path` and
  `notebook_path`) replaces, inserts or deletes one cell and writes only that cell anew: every other cell keeps its
  exact bytes. A notebook with a top-level key written twice is refused, since readers disagree on which one counts. It goes through every check a file edit does: it asks as an edit with a diff, it can't write
  outside a worktree session's own folder, the plan agent can't use it, and it always asks for your config files,
  hook scripts, the database and Git's data.
- **Side questions (`/btw <question>`):** a one-off answer from the session's context, also while a turn runs, in a
  card over the message box (Copy, Esc closes it; a second `/btw` replaces the first). Nothing is stored in the
  session. When there is no answer the card says why in one line (budget, too many requests, usage limit, too long,
  no text). It sends only completed steps and stops at a spent budget like every model call. Commit message
  suggestions use the same path.
- **Session import ("Import session…" in the New session menu, a project's menu as "Import session here…", and the
  palette):** a file written by Export becomes a new session, which opens. The palette and the New session menu
  import into the open folder, else the default folder, else No project. It gets fresh ids and the conversation
  only. The file is checked (at most 64 MiB, 20,000 messages, bounded nesting) before anything is written; permissions,
  settings, parent, fork, revert, snapshots, signed reasoning, instruction updates, model and folder switches and
  tool metadata that points at another machine are dropped, and images go through the same checks as attached
  ones (size read from the header first, at most 64 images and 64 million pixels per file), so an imported session
  can be opened, forked and continued but can't revert files. Everything a later request sends is rebuilt from
  checked values: media types from the bytes (never the data URI's), no blank text blocks, no row that lowers to
  nothing, the first turn a user one, token counts and times clamped, title without invisible or reordering
  characters. The import runs off the window's thread; closing the app, or starting another import, cancels one in
  progress. Rows the window would show in the app's own voice are neutral: what the file says a hook or a
  subagent wrote shows as "From the imported file", and imported errors, failed compactions and command chips are
  not taken. A refusal never quotes the file. Imported PDFs are checked by their header only, as attached ones are.
- **Notes (`/memory`):** `/memory <note>` offers the project's and your own `AGENTS.md`; Enter adds the note as a
  line to the one picked (the project file is at the root of the session's checkout, a worktree session's own) and
  a notice says where it went. `/memory` alone opens either file in your editor. When the project's `AGENTS.md` is
  a link, it is followed only to an `AGENTS.md`/`CLAUDE.md` of the checkout that isn't in Git's data or a file the
  agent's tools always ask about, and the note is written into that file. A worktree that is gone is not made again
  for a note. A project `AGENTS.md` that is a hard link takes no note. A `/memory` or `/btw` line (leading spaces,
  a dismissed menu, a pasted block, an edited message, a retry of one) is never sent to the model as a message.
- **Text you didn't type runs no command:** while the message box holds any text you didn't type or paste into it
  (brought back with ArrowUp, put back by a rewind or a message that didn't send, restored after a restart, or
  brought back by undo or redo: an imported session's history included), a `/` line in it runs nothing on Enter and
  no command menu opens (Enter says why), until you clear the box or replace all of it by typing or pasting.
  Pasting counts as typing.
- **Deleting a session closes it to new turns** from the first check until its row is gone: a running session is
  refused (or kept, by Delete all) before anything is let go, and nothing (a prompt, a background job's completion,
  a schedule) can start it between its SessionEnd hooks and the delete. A session is held for one delete at a time.
- **Scheduled prompts (`experimental.schedules`) fire only from their own folder's core.** Before, a scheduled
  turn could be started by another open folder, under that folder's settings (its agents, permission rules and
  hooks), and past a delete in progress in its own folder; it no longer can. A schedule whose folder isn't open
  waits and fires, by its missed-run rule, once that folder's core runs. The folder matches however it is spelled
  (a trailing separator; on Windows, letter case and slashes).
- **Go to message:** Ctrl G (or "Go to message…" in the palette) lists the session's messages, newest first, to
  filter and jump to; Ctrl Shift ↑ / ↓ move to the previous or next one. The view lets go of the bottom there.
- **A `/compact` your PreCompact hook refuses** now says so with the hook's reason; before, it ended silently.
- The tool row for notebook edits shows the cell's diff like any file change.
- Hooks that time out or are interrupted no longer leave members of their process group that ignored SIGTERM, and a
  hook run dropped while its output drains (a SessionEnd pass out of time) kills its group, without waiting for the
  kill (on Windows `taskkill` is started, not waited for, so exit keeps its grace).
- Links to files in a `/btw` answer open in the editor like the transcript's.

## 1.5.0 (2026-11-26)

- **LSP diagnostics now use per-project approval (`TrustKind::Lsp`) and are on by default for approved projects.**
  Opening a folder with matching installed language servers on `PATH` asks once before any server starts (because
  language servers run the project's own config, plugins, and build tooling outside the shell sandbox). Revoking
  approval or setting `"lsp": false` stops running servers immediately, and a new language ecosystem added to the
  project asks again. Setting `"lsp": false` in your own or project config disables LSP without asking; a project
  config still cannot set `"lsp": true` to override your own `"lsp": false`.
- **Hardened Linux shell sandbox (still opt-in / experimental):**
  - Isolates process visibility and terminal session (`--unshare-pid --new-session`, probed up front by `bwrap_path()`).
  - Mounts `<root>/.git` itself read-only inside the sandbox (both main-folder `.git/` directories and worktree
    `.git` gitfiles) so commands cannot edit, remove, or rename `.git` to poison git hooks or repository config.
  - Gives each session a persistent writable cache directory (`~/.anysola/sandbox-cache/<session>`, removed when the
    session is deleted) wired to `TMPDIR`, `XDG_CACHE_HOME`, `npm_config_cache`, `PIP_CACHE_DIR`, `GOCACHE`,
    `GOMODCACHE`, and `UV_CACHE_DIR`.
  - Extends the sandbox to scheduled `{run}` checks and command template ``!`cmd` `` placeholders.
  - Surfaces `"sandboxed": true` in shell tool metadata and adds a concise hint when a failed sandboxed command hits
    `Read-only file system`.
- **Worktree Git defense-in-depth:** `verify_checkout` now also verifies `admin/commondir` resolves back to the
  repository's common `.git` directory, and worktree tree snapshots (`session_tree`) run with
  `-c core.fsmonitor=false -c core.hooksPath=/dev/null` (without disabling hooks on main-folder Apply commits).
- **Desktop Settings & Trust UI:** Trust cards now cover language servers (`Language servers`), Settings › Advanced
  shows a per-project `This project's language servers` trust group, and the global LSP toggle reflects the new
  default.

## 1.4.3 (2026-11-26)

- Hooks can name the shell they run in: `"shell": "powershell"` (or `bash`, `cmd`, a path) next to a hook's
  `command` in your own config. A project's hooks can't choose one; the field is ignored there with a warning.
- On Windows, Git Bash installed for one user (under `%LOCALAPPDATA%\Programs\Git`) is found too, and WSL's
  `bash.exe` is no longer picked as the shell when Git Bash isn't installed.
- In a worktree session, a `PreToolUse` hook that can't run (exit code 126 or 127) still blocks the call, and now
  says why that is likely: folders Git ignores, like `.venv` or `node_modules`, aren't copied into the worktree.
  Create them with a worktree setup command, or use an absolute path in the hook.
- LSP diagnostics (still off by default) are sturdier when turned on: diagnostics that don't arrive in time are
  left out instead of showing an earlier version's, a server that stops reading or answering never holds up an
  edit, edited files are closed again after their diagnostics, a broken server is restarted once and then left
  to rest, idle servers stop, at most four run at once, and stopping one stops what it started.
- Undoing an apply: the session remembers which branch the apply went to, a crash in the middle of an undo is
  no longer reported as an apply cut off, and the note about main-folder edits kept in a stash survives an undo.
- Recreating a worktree whose "Bring main in" wasn't finished makes that merge again with Git when the session
  worked during it, so the main folder's files no longer show up in Review as the session's own.
- Settings › Hooks says which shell hooks run in, and each hook can pick its own (PowerShell, Git Bash or cmd on
  Windows, or another by name or path); the starters are written for the shell picked. On Windows, hooks added
  from the PowerShell starters of 1.2 and earlier get `"shell": "powershell"` once, so they run as they did then.
- Undoing an apply only rewinds the branch the apply went to, puts the main folder back when the undo can't be
  recorded, and an undo cut off by a crash is finished or put back at the next start. A commit you already pushed
  is undone only after you confirm. When the main folder has moved on, the way out offered is `git revert`.
- The embedded terminal keeps up with programs that print fast (`yes`, a long log) without freezing the window,
  closing it ends what runs in it, reloading the window leaves no shell behind, and it opens your
  `shell` setting or `$SHELL` (fish and nu included).
- Discarding or deleting a worktree session (one, or all) closes its terminals and stops its language servers,
  and only once nothing will refuse: a refused discard leaves your terminal open.
- When Anysola Code crashes, is killed or closes to update, what it started goes with it: on Windows at once
  (shell commands, hooks, MCP and language servers, a worktree's setup command), on Linux at the next start
  (a terminal's leftovers too). On Windows this holds for every close: background processes started directly by
  the agent's commands or a hook now close with the app. The update's installer,
  and the editor or browser Anysola Code opens itself ("Open in editor", links), are never touched. Closing to
  update also stops setup commands and terminals, and discarding or deleting a worktree ends what its finished
  setup command left running (`npm run dev &`).
- A previewed page's `alert`, `confirm` and `prompt` now do nothing instead of covering the whole app. The tablet
  preset in a narrow preview scrolls instead of cutting off the page's left side, and a narrow message box no
  longer puts the send button over the model picker.
- Settings › Advanced has switches for LSP diagnostics and the shell sandbox (both still off by default), and
  says when the sandbox can't start on this computer.

## 1.4.2 (2026-11-25)

- Security fixes for 1.3.0–1.4.1, and two defaults change:
  - LSP diagnostics are now off by default: a language server runs the project's own build tooling outside any
    sandbox and without project approval. Turn them back on with `"lsp": true` in `~/.anysola/config.json`.
    A project's config can only turn them off; until now its `"lsp": true` could turn them back on.
  - The shell sandbox is now experimental and off by default; worktree sessions no longer turn it on by
    themselves. Turn it on with `"sandbox": true` in `~/.anysola/config.json`. When it is on but can't start
    (bubblewrap missing, user namespaces restricted, Windows), shell commands are refused with the reason
    instead of running unconfined. A project's `"sandbox"` is ignored with a warning, as `"shell"` is.
  - The sandbox no longer makes any folder but the session's own writable: not an approved outside working
    directory, not the worktree's `.git/worktrees/<name>` folder.
  - The live Preview can no longer navigate the app window away (or open popups), not even on a click. A
    `[::1]` address is opened as `localhost` (it used to stay blank).
  - Undoing an apply refuses, naming the file, when a file the commit removed is back in the main folder
    (ignored files included) instead of overwriting it, or when an ignored file sits in a folder the commit put
    in a file's place instead of deleting it, and refuses on a detached HEAD. A file only touched since (same
    content) no longer blocks it.
  - "Delete all sessions" closes the embedded terminals of the worktrees it removes. Ctrl+V in the terminal
    now pastes on Linux too, and keeps bracketed paste, so a pasted multi-line command waits for Enter where
    the shell supports it.
- Taken back from earlier notes: 1.4.0's "enabled automatically for isolated worktree sessions" (it is off by
  default now), and 1.4.1's "so `git` and build tools work inside worktrees": in a sandboxed worktree session
  `git add` and `commit` don't work, and package caches under the home folder can't be written. The sandbox only
  limits where the agent's shell tool writes; reads and the network stay open, and everything else that runs
  commands is outside it: hooks, formatters, LSP servers, scheduled checks, MCP servers, shell placeholders in
  command templates, your own `!` commands, the worktree setup command and the embedded terminal.

## 1.4.1 (2026-11-24)

- Security & reliability hardening from a full pass over 1.3.0/1.4.0:
  - Project config files can no longer disable or weaken the `sandbox` setting.
  - LSP diagnostics only resolve language servers from `PATH` (never untrusted project-local `node_modules/.bin`
    or `.venv/bin` binaries), reply to server-initiated JSON-RPC requests (`workspace/configuration`,
    `window/workDoneProgress/create`), normalize Windows `vscode-uri` paths, and eliminate lost wakeups.
  - Linux `bwrap` sandbox now binds a worktree's `.git/worktrees/<name>` admin directory and redirects `TMPDIR`
    and `XDG_CACHE_HOME` into the private `/tmp` tmpfs so `git` and build tools work inside worktrees.
  - Windows hook shell selection prefers Git Bash even when `SHELL` is set to PowerShell and checks standard
    Git for Windows install paths.
  - Discarding or deleting a worktree session now closes any embedded terminal holding that folder open,
    early terminal output/exit events are buffered across open, and `undo_apply` recovers cleanly on errors.
- UI polish:
  - Preview shortcut moved from `Ctrl Shift V` (which clashed with paste) to `Ctrl Shift O`.
  - Terminal and Preview panels drop hard hairline borders and shadows in favour of Grafit tone steps, matching
    header heights, transparent terminal canvas, dark-friendly iframe background, drag-safe iframe resizing,
    and clamped widths/heights on narrow windows.

## 1.4.0 (2026-11-24)

- Post-edit LSP diagnostics: after `edit` or `write`, Anysola Code checks the changed file with an installed
  language server (`typescript-language-server`, `rust-analyzer`, `basedpyright`/`pyright`/`pylsp`, `gopls`,
  or `clangd`) and appends errors and warnings directly to the tool output so the agent catches mistakes
  immediately. Set `"lsp": false` in config to disable it; servers are started lazily and stopped on exit.
- Live local Preview panel beside the conversation (`Ctrl Shift V`, the header button, or the Ctrl K palette):
  embeds a `localhost` / `127.0.0.1` dev server with reload, Desktop/Tablet/Mobile viewport presets, external
  browser handoff, and automatic detection of local URLs printed in the embedded terminal.
- Shell sandbox on Linux (`bwrap` / bubblewrap): mounts `/` read-only, `/tmp` as a private tmpfs, and limits
  writes to the session's working folder. Enabled automatically for isolated worktree sessions when `bwrap` is
  available, or opt-in for main-folder sessions via `"sandbox": true` (`{"enabled": true, "network": false}`
  to also isolate network access; `"sandbox": false` disables it).

## 1.3.0 (2026-11-24)

- Embedded interactive terminal drawer at the bottom of a session (`Ctrl \``, the header button, or the Ctrl K
  palette). It opens in the session's working folder (its worktree when isolated, otherwise the main folder),
  resizes by dragging its top edge, and stays alive when you switch sessions.
- Undo the last worktree apply from Review, the worktree menu, or the Ctrl K palette. It reverts the main
  folder's branch only when `HEAD` is still that applied commit and none of its files have uncommitted or staged
  edits, while keeping the worktree's changes intact so you can adjust and apply again.
- On Windows, hooks now use Git Bash by default when it is installed (unless a `shell` is configured), so
  Claude Code-style `"$CLAUDE_PROJECT_DIR"/.claude/hooks/*.sh` commands work out of the box.

## 1.2.0 (2026-11-24)

- In a Git folder a new session works in its own worktree and branch, so sessions don't change each other's
  files or the main folder. Review shows its changes; Apply makes them one commit on the main folder's branch and
  the session goes on from there; Discard deletes the worktree and branch. Choose "Main folder" to work as before.
- Hooks in a worktree session run from the worktree. Local hook and config files under `.claude/` and
  `.anysola/` that Git ignores are copied in when the worktree is made; later changes to them in the main
  folder count after Recreate.
- A new worktree gets the main folder's ignored `.env` files and runs the folder's setup command (Settings), with
  its output in the conversation; "Start now" doesn't wait for it.
- When the main folder moved on in the same lines, "Bring main in" merges it into the session's branch so the
  conflicts can be resolved there. Edits in the main folder to files an apply touches can be set aside and put
  back.
- A session in its own worktree never writes into the main folder or another session's worktree, in any mode.
  Only its file tools are held to the worktree: shell commands and MCP servers are not confined.
- Applying never overwrites a file the main folder has outside Git (an ignored `.env`): it is set aside with the
  other edits in the way and put back. A crash during an apply puts those edits back at the next start, or says
  which stash holds them.
- Deleting a session whose worktree has changes not applied asks first.
- Writing into a `.git` folder with the file tools always asks, in every session.
- A branch from an earlier message gets its own worktree with the files as they were at that message.
- A session moved into a worktree by the agent now rewinds and reviews that worktree's files, not the main
  folder's.

## 1.1.8 (2026-11-24)

- A turn that stops at its budget sends a notification, like a finished one.
- A branch keeps its source's title; the branch icon marks it.
- Deleting a session also drops its usage record.

## 1.1.7 (2026-11-24)

- Ctrl K opens a palette: recent sessions first, then commands with their keys (new session, modes, review
  changes, branch, budget, settings).
- A session can have a budget, a share of the 5-hour window. It shows in the header, subagents count toward it,
  and every model call stops there, `/compact` included. "Budget reached" offers to raise or remove it.
- Branch from any of your messages but the first: the conversation up to it is copied into a new session. Files
  are not rewound; the folder stays as it is. A branch keeps its mark after a rename.
- Pressing Escape twice stops a running turn wherever the focus is, not only in the message box.
- Shortcuts work on non-Latin keyboard layouts, and on Turkish Q, Ctrl ç no longer stops a turn.

## 1.1.6 (2026-11-21)

- Settings > Usage names limits plainly: "5-hour limit" and "Weekly limit", "Resets in …", and each saved reset
  says what it resets ("Resets 5-hour and weekly limits") instead of "Starts both windows over".
- A pass over the app's wording: one word for each thing (Git, sign-in, subagents, the task list), and notices
  cut to what you need. The commit button no longer reads "to this commit" when no branch is checked out, the
  hooks notice names the button that stops them, and a session busy elsewhere says "another copy of Anysola Code".

## 1.1.5 (2026-11-20)

Fixes from a second look at 1.1.4's streaming.

- A call cut off while it was being written is kept with its file or command, but a long text in it is shortened
  to its start: a file cut off by the length limit no longer rides along, whole, in every later request.
- A tool call whose input the model wrote with a raw tab or line break inside a string is read as it meant, instead
  of failing and being written again (tool inputs are no longer checked by the API while they stream).
- A call that finishes while the model is still writing is stored before the window hears of it, so its row can't
  stay spinning.
- A long reply grows in fewer, larger steps, which keeps typing and scrolling smooth while it arrives; stopping a
  reply shows what was written at once.

## 1.1.4 (2026-11-20)

The conversation streams the way the model writes.

- A file being written fills in as the model writes it. 1.1.2 drew the lines as they arrived, but the API held a
  tool's input back until each field was whole, so a large file showed only its name for as long as the model
  took to write it (24 seconds for an 8 KB page) and then landed at once. Tool inputs now stream as they are
  generated.
- A command's output shows under its row while it runs: its last lines and a line count, with progress bars and
  colours as a terminal shows them. It used to be a spinner until the command ended.
- A call that finishes while the model is still writing the next one settles at once, instead of spinning until
  the whole message has arrived (1.1.2's known issue).
- A reply's text appears at an even pace instead of in the clumps it arrives in. With "Reduce motion" on it shows
  as it arrives.
- A call stopped or cut off while the model was writing it keeps what was written: its row still names the file or
  the command.
- A conversation started before this version goes on normally: its earlier hidden reasoning is dropped once, since
  the tool definitions changed.

## 1.1.3 (2026-11-20)

Review shows long changes whole.

- With several long diffs open, Review squeezed every file to fit the panel and cut its diff off, and the list
  didn't scroll. Each file keeps its full height now and the list scrolls to the last line of the last file.
- The same for the list of background commands when more than six run, and for the button under a long notice.

## 1.1.2 (2026-11-19)

Tool calls show while the model writes them.

- A file being written shows its name, a line count and its last lines as they arrive; an edit shows its new
  text the same way; a command appears as it is typed, and other tools fill in their one-line summary. It used
  to be a nameless spinner and then the whole call at once. When the call is ready the row becomes the usual one,
  in place. A program the agent writes for itself shows as "Writing a script" with its length, not its text.
- The status line says "Thinking" while the model reasons, and the conversation keeps following new output when
  a row grows on its own.
- A call that was stopped before it ran says what it would have done ("Write") instead of "Wrote", and a call cut
  off when the app closed is shown as interrupted after reopening.
- The window's minimize, maximize and close buttons light up as round buttons like the rest of the header: Close
  was cut by the panel's rounded corner.
- Known: a call that has finished keeps its spinner until the model's whole message has arrived.

## 1.1.1 (2026-11-19)

What a project's files can change about your own rules, closed further, and the approval pages finished.

- Your "deny" always wins. A project's rule can no longer turn a refusal of yours into a question (1.1.0's known
  limit), and a project's allow rule cannot lift it even after you allowed that project's rules. The same holds for
  policies: a project's policy never lifts one of yours that refuses. A project's rules that ask or deny apply at
  once, as before.
- Subagents can no longer do more than the session that started them. Each request of a subagent is decided by
  the strictest of its own rules and those of every session above it, so a General subagent started in Plan mode
  cannot change files outside the plan folder, and your rules for Build or for an agent of your own also hold for
  the subagents it starts. A question raised that way says it was asked by a subagent. The mode you are in now
  governs the whole tree: switching Plan to Build also lets subagents still running make changes.
- A project cannot change which agent your sessions run on: its `default_agent` is ignored when you set one
  yourself, and it cannot turn off, hide or change the kind of a built-in agent or one of yours. A project's
  command that names another agent runs as a separate task under your session, bound by it, instead of switching
  your session (for example out of Plan mode); your own commands switch as before. A project cannot replace one
  of your own commands by defining one with the same name. A command that runs as a separate task shows what
  you typed and then the task as a subagent you can open.
- Shell commands inside a project's command template (``!`…` ``) follow your permissions: a refused one does not
  run, and one your rules ask about asks you first. They used to run without a question. Stop while that
  question waits cancels the whole command, and a command with a step you declined says so in its message.
- Rules that name files from the project's root, such as `read secrets/*`, also hold in a worktree of the project
  and when you open a subfolder of it. A permission question can list a file under more than one name because of
  this. Search results leave out files your `read` rules refuse or ask about and say how many were left out.
- Rules apply to the file a path really leads to. A symlink in a repository, or another spelling of the same
  path, no longer gets around a rule that refuses or asks, and a symlink that leads out of the project counts as
  outside it: reading or writing through it asks like any other outside path.
- The agent can only rename or move its own session, and only move it to the project's root or one of the
  project's worktrees. A project cannot choose where worktrees are created, and no worktree is created inside or
  around the folders your own agents, commands, skills and settings load from.
- You can take back what you allowed a project. Settings → Permissions, Instructions, MCP servers and Advanced
  have Stop allowing, as Hooks has; it applies at once in open sessions, from the agent's next step: the rules
  stop allowing, the MCP servers stop, the downloads are no longer used. You can allow it again from the same row.
- Allowing something in Settings shows it as in effect right away; it used to disappear until Settings was
  reopened. Settings → Permissions also lists rules written for a single agent (`agents.<id>.permissions` and
  agent files) and names the agent, while they wait and once in effect.
- An instruction URL, a skill URL or a repository that cannot be downloaded stays listed with the reason
  ("404 Not Found", "timed out") and Try again; it used to vanish. A failed instruction URL is also tried again
  the next time the config loads. Instruction URLs larger than 1 MiB or that are not text are skipped with a
  reason.
- The approval question says when a project's downloads happen: when you open the project and when its config
  changes; repositories are updated at most once a day. It used to say "each time".
- The header's change count in a git project is the net difference, the same numbers as Review: editing one line
  three times counts once. Outside git it still adds up every edit.
- Discord status uses Anysola Code's own Discord application, so turning it on in Settings → Discord is enough;
  the application ID there is an optional override. It stays off until you turn it on.
- In Plan mode the agent tells you how to leave it the way the app names it (Build this plan, or another mode).
- Not changed, so you know: a project's config can still choose the model, replace an agent's prompt, and turn
  snapshots off; a child session follows its parent's current mode, not the mode it was started in; and a
  shell command is judged by your `shell` rules only, so `cat` reaches a file a `read` rule refuses unless a
  `shell` rule stops it.

## 1.1.0 (2026-11-18)

The terminal app is retired. Anysola Code is the desktop app for Windows and Linux.

- The `anysola` command line and its TUI are no longer built or released: no CLI archives, no install scripts and
  no new npm packages. 1.0.9 was its last version: an installed terminal app no longer gets answers from Anysola,
  only a note that it has been retired.
- If you used the terminal app, download the desktop app from www.anysola.com/code. Your sessions, sign-in and
  settings in `~/.anysola` carry over; then remove the old binary with `anysola uninstall` or
  `npm rm -g @anysola/code`.
- Not in the desktop app: `anysola run` (one prompt without a window, used in CI and by `Anysola/code-action`),
  the editor integration (`anysola acp`), importing a session file, and the import of 0.5.x data on first start.
- Messages that told you to run `anysola login` now say to sign in again.
- A project's MCP servers and formatters need your approval once, like its hooks. When a project's config defines
  them, the app asks before starting them, in one question per project file that lists its hooks, its MCP servers
  (with the headers and environment they would send) and its formatters. Until you allow it those servers are not
  started and those formatters do not run; your own servers and formatters are not affected, and a project file
  that redefines one of your servers says so and changes nothing until you allow it. A change to them asks again.
  Settings → MCP servers shows a project's servers that wait, with Allow.
- A project only tightens your rules until you say otherwise: the rules in its config, its agents and its agent
  files that would let the agent act without asking (and its policies that would turn off your own servers or
  providers) wait for your approval, in the same question; its rules that ask or deny apply at once. Settings →
  Permissions lists what waits, and no longer shows a project's unapproved rules as if they were in effect.
- A project's config makes the app download nothing until you allow it: instruction URLs and skill URLs are not
  fetched and git references are not cloned before that. Settings → Instructions lists what waits. A project's
  instructions can only name files inside the project; your own config may still name any file.
- A project starting sessions on an agent of its own is asked about with its rules.
- Opening a folder no longer reads a project file that is not a regular file or is larger than 1 MiB (config) or
  4 MiB (instructions, agents, commands, skills): a config linked to a device used to exhaust memory.
- A project's config can no longer choose the shell that runs commands: `shell` only works in your own config.
- The agent's edit and write tools also ask before changing your global `AGENTS.md` and the agent, command and
  skill folders in your config directory. `{file:…}` in a config reads at most 1 MiB, and only regular files from a project's config.
- Names and commands from a project are shown with invisible and direction-changing characters written out, and
  a header or environment value that takes one of your files or variables is shown as the project wrote it
  (`{file:…}`, `{env:…}`).
- Known limit: a project's rule that asks can still turn one of your denials into a question, because the last
  matching rule decides.

## 1.0.9 (2026-11-18)

Hooks: commands of your own that run around the agent's work, in the terminal, the desktop app and `anysola run`.

- Hooks. A hook is a command you configure under `hooks` in your config; it gets the moment as JSON on stdin and
  answers with its exit code and what it prints.
  - Five moments: before a tool runs (it can stop the call), after a tool runs (it can tell the agent what it
    found), when you send a message (it can stop it or add context), when the agent would finish (it can keep it
    working, for example until the tests pass) and when a session starts (it can add context).
  - The contract is Claude Code's, so hook scripts written for it run unchanged: the same `hooks` block, the same
    JSON on stdin and stdout, exit code 2 blocks. Tools are named both ways (`shell` is also `Bash`, `path` is also
    `file_path`).
  - Hooks only tighten. A hook can block, ask you, add context or keep a turn going; it cannot allow something your
    rules, your organization's policies or the session's mode would not.
  - They cover every route to a tool: calls from Code Mode programs and from subagents fire them too. They see
    the input the tool actually runs, with `file_path` resolved through symlinks, and a `PreToolUse` hook that
    cannot be run (its command or script is missing) blocks the call instead of letting it through.
  - A project's hooks run only after you allowed them, and again after they change. In the open session the
    version you allowed keeps running until you allow the change (refusing it does not switch the guard off), so
    the agent cannot drop a project's guard mid-session by editing the file. Hooks in your own config
    (`~/.anysola/config.json`) run without asking; a guard that must hold against the agent belongs there.
  - Desktop: Settings → Hooks adds, edits and removes your hooks with a form (three starters to begin from), shows
    a project's hooks with their state, and turns hooks off. The conversation asks about a project's hooks before
    your first message, shows what a hook did under the tool it ran for, and puts a message a hook stopped back in
    the message box.
  - Terminal: the same lines under each tool, a dialog for a project's hooks, `/hooks` to see and decide, and
    `anysola hooks` / `anysola hooks trust` / `anysola hooks deny` outside the TUI. `anysola run` skips hooks that
    are not allowed and says so once.
  - Not in this release: other moments (before a compaction, when a subagent finishes, …), hooks that are not
    commands, a hook allowing a call or rewriting its input, and reading `.claude/settings.json`.
- The agent's edit and write tools always ask before changing your config files, the files your hook commands
  run, the database or the desktop app's preferences, whatever the rules allow.
- A session forks as often as you like. The second fork of the same session failed with
  `UNIQUE constraint failed: message.id` and left an empty "(fork #2)" session behind; a fork that cannot be made
  now leaves nothing.

## 1.0.8 (2026-11-18)

Anysola Code Desktop for everyday use: nothing waits out of sight, nothing typed is lost, and nothing needs a
terminal.

- Nothing waits out of sight.
  - A permission, a question or a form that is waiting comes back when you reopen its session or the app catches
    up; it used to be gone while the turn waited for it forever.
  - MCP servers can ask with a form (elicitation): the conversation shows it with a control per field, and you
    submit, decline or dismiss it. Forms were declined without being shown.
  - A message sent while a turn runs shows as a chip above the message box: send it now (it joins the running
    turn), edit it, or remove it. After a stop or a failure, what was still waiting stays there with Send.
  - Commands the agent left running in the background are listed above the message box, each with Stop.
  - While it works, the conversation says what runs now and for how long; a finished turn says how long it took;
    Stop answers at once and leaves "Stopped." in the conversation. A long-running command shows as a row while
    it runs.
  - The footer shows how full the model's context is, with Compact when it fills.
  - Closing the window while a turn runs asks first. An update waits for the running turn, shows its download,
    and stops MCP servers and background commands before it restarts.
- Nothing typed is lost.
  - A draft, its images and its review comments belong to their session; its text survives a restart.
  - A message that could not be sent goes back into the message box.
  - Arrow up recalls what you sent; a long paste folds into a chip; Escape stops a turn on the second press.
- Errors say what to do. A full usage window shows when it starts over, with "Use a saved reset" and "See usage"
  at the message box; a lost connection says so and retries; an expired sign-in offers Sign in again; a model
  that is not available opens the model list. A database that cannot be opened has its own screen.
- Files and folders open in your editor: VS Code, Cursor, Windsurf, Zed, the JetBrains IDEs, Sublime Text and
  Notepad++ are found on their own; Settings › General picks one. Paths in the conversation, in Review and in
  links open there; each also has Reveal in folder and Copy path. With no editor, a file is shown in its folder.
- Programs are found when the app starts from the Start menu or a desktop launcher: the app reads your shell's
  PATH (Linux) or the registry's (Windows), so `npx`, `uvx`, `git` and `gh` are found as they are in a terminal.
- Git without a terminal.
  - Commit lists the changed files with checkboxes and names where the commit goes.
  - Conflicts are listed, each opens in the editor, and committing waits for them: Commit used to commit the
    conflict markers.
  - A missing name and email are asked for in place; Pull appears when the remote is ahead; a missing Git says so
    with a link.
  - Errors are sentences (no credentials, a rejected push, a signing failure, a locked index), and nothing waits
    forever on a prompt no one can see.
  - Open pull request works for GitLab, Bitbucket and Azure remotes, picks the branch's own remote, and opens
    the existing pull request when there is one.
- Finding your way.
  - The sign-in and home screens say what the app is; a new session offers starters and names its mode.
  - Shortcuts: Ctrl B folds the sidebar, Ctrl L goes to the message box, Ctrl . stops, Alt Up/Down moves between
    sessions, Ctrl Shift N starts a session in the same folder, Ctrl Shift D opens Review, Ctrl plus/minus zooms,
    and Ctrl / lists them all.
  - Icon buttons have tooltips; menus work from the keyboard and stay inside the window at any size.
  - The session's header has a menu (rename, open in the editor, open folder, copy path, export, delete);
    deleting a session can be undone for a few seconds.
  - The account menu links to help, feedback and what's new.
  - A reply can be copied; sent images show as thumbnails and open full size.
- MCP: signing in can be cancelled (the browser step no longer holds its port), a server that fails or needs a
  sign-in says so in the conversation, and a command that is not found says which program is missing.
- The terminal app answers an MCP form's choices with the option's value and supports forms with several
  choices.

## 1.0.7 (2026-11-17)

Settings for Anysola Code Desktop, and a conversation that starts folded.

- Desktop has a Settings screen: the row above your plan, or Ctrl+comma.
  - Account, Usage and Billing: your plan, the devices signed in to your account (revoke one from here), both usage
    windows with when they start over, banked resets you can use, and requests per day and per model.
  - General, Appearance, Conversation, Notifications and Keyboard: the default folder, the mode new sessions start
    in and the default model; a light theme and one that follows the system, text size, conversation width, wrapped
    code and reduced motion; which events notify you; the send key (Enter or Ctrl+Enter); every shortcut.
  - MCP servers: add a remote or local server, switch it off, sign in and out, remove it. Each shows its state, its
    tools and prompts, its error in full, and the file that defines it. The terminal's `anysola mcp add` is no
    longer the only way.
  - Skills, Commands and Instructions: what the agent picks up for the open folder, the file each one came from,
    and every place that is looked in. A switch turns Claude Code's skill folders off. Your personal instructions
    (`~/.anysola/AGENTS.md`) are edited here.
  - Permissions: the answers you saved with "Always allow", per project, with Remove.
  - Advanced: web search, the task list, subagent depth, automatic summarizing, snapshots and the shell, written
    to `~/.anysola/config.json` with its comments kept; a setting a project file overrides says so.
  - Discord: show what you are working on as your Discord status. Off by default; it needs a Discord application
    ID.
  - Data and About: where everything is kept, cache sizes with Clear, exporting a session, deleting all sessions,
    the log file, the version and links.
- In a desktop conversation, a file change and a command's output are one row that opens on a click; long code
  blocks and messages are cut with "Show all"; a permission or question card keeps its buttons on screen however
  long the diff is; Review opens every file only when six or fewer changed. Conversation settings change each of
  these.
- Desktop writes to `~/.anysola/log/anysola.log`, as the terminal does.
- A config file with a comment after its last entry's comma (`"a": 1, // note` before `}`) loads; it was refused
  as invalid JSON.
- `anysola mcp add` refuses a command whose program is empty.

## 1.0.6 (2026-11-17)

The first release of Anysola Code Desktop, and a scan of the paths only a real install runs, Windows above all.

- Anysola Code Desktop for Windows (installer) and Linux (AppImage, .deb) is on the release page: your sessions
  from the terminal, with the conversation, diffs, permission cards and review in a window. It shares its
  sessions and sign-in with the CLI and updates itself.
- On Windows, the output of PowerShell and cmd commands keeps Turkish and other non-ASCII letters; it used to
  come back as `�`. The terminal is left on the UTF-8 code page afterwards.
- `anysola update` no longer says "Updated" when the installer could not be downloaded, and when the latest
  version cannot be checked it stops instead of installing anyway (`--force` installs regardless).
- `anysola login` signs in again when the server rejects the stored token, instead of answering "Already signed
  in". `anysola login --force` keeps the old token until the new sign-in has worked.
- `anysola run` and editors over ACP say "Not signed in. Run `anysola login` or set ANYSOLA_TOKEN." or "Cannot
  reach …" where they said "No model is available for session …".
- Formatters installed in `node_modules/.bin` (prettier, biome, oxfmt) and formatter commands that start with
  `npx` run on Windows; they were silently skipped.
- The system proxy set in Windows or macOS settings is used.
- Alt+V pastes an image from the clipboard on Windows, where the terminal keeps Ctrl+V for itself, and a
  clipboard whose image cannot be read still pastes its text.
- An attached image the model cannot take no longer breaks the session for good: BMP is converted, and SVG,
  TIFF, HEIC, AVIF and ICO are refused before the message is stored.
- Two prompts sent to one session at the same moment no longer start two turns; the second waits for the first.
- Restarting after `/update` starts the new version on Linux. `$EDITOR` may have spaces in its path. Prerelease
  versions order by their numbers (`rc.10` after `rc.9`).

## 1.0.5 (2026-11-15)

- A turn could fail with "This model does not support assistant message prefill. The conversation must end with a
  user message." on current models (seen with Claude Haiku 5.5). A request now never ends on an assistant turn: the
  step-limit notice goes in with the tool results instead of as an assistant message, and any request whose history
  ends on the model's own reply gets a short user turn after it.

## 1.0.4 (2026-11-09)

The rest of the scan behind 1.0.3: the remaining hangs, races and rough edges.

- The edit tool refuses a file that is not valid UTF-8 instead of silently rewriting every odd byte as `�`, and
  edits and writes land through a temporary file and a rename, so an interrupted write cannot leave a truncated
  file behind.
- `anysola mcp auth` and the MCP sign-in no longer hang when the browser opens an idle connection to the callback
  port; the sign-in gives up after five minutes, and the OAuth metadata, registration and token requests time out.
- A local MCP server whose process died is started again when it is next needed (up to three times), instead of
  staying failed until you reconnect it by hand.
- Pasting from the clipboard, writing into the terminal pane and decoding a large image no longer block the UI; the
  first keys typed into `$EDITOR` are no longer swallowed by the TUI.
- The crash screen's Restart continues in the directory you had moved to with `/cd`, not the one you started in,
  and no longer reopens a session whose opening crashed. A second `/cd` while one is still changing is refused, and
  a prompt typed meanwhile waits instead of going to the old core.
- Keys typed in the moment a permission or question appears are not taken as its answer (300 ms grace, Esc still
  works), and a prompt can be answered from the keyboard while the terminal pane has focus.
- The mouse wheel scrolls what is under the pointer: the diff viewer, the terminal pane's scrollback, or the
  conversation. `G` jumps to the end of the diff. A drag no longer sticks after the window loses focus.
- Copying a selection with CJK or emoji text no longer inserts a space after each wide character, and clicks on
  rows with such text land on the right target.
- `/connect` finishing after you closed its dialog no longer closes whatever dialog you had opened instead, and an
  abandoned sign-in is not stored.
- An interrupted turn's undo waits until the turn has stopped. After a burst of events the session's busy state is
  re-checked, so a lost event cannot leave a tab spinning for good.
- Starting two `anysola` processes at the same moment on a fresh install no longer fails one of them on the schema
  migration; a huge single-line file no longer makes the read tool buffer it whole; a broken system certificate
  store no longer makes every command panic; an `oauth.callback_port` above 65535 is reported instead of wrapped.

## 1.0.3 (2026-11-09)

Fixes from a scan for anything that interrupts a session: hangs, loops, lost input and crashes.

- A model stream that was cut after the answer had started (a dropped connection, or an `error` event from an
  overloaded relay) was resumed again and again with no pause and no limit, dozens of requests a second, each one
  counted against your usage, until you pressed Esc twice. It is now resumed three times with a growing pause, then
  the turn fails with the error.
- Turkish and other multi-byte characters were sometimes corrupted into `��` when the network split them across two
  packets. This reached the text on screen, the saved conversation and, through the write and edit tools, your files.
- A stalled title request kept the session spinning with the answer already on screen, and the next prompt waited
  behind it. A turn now waits at most 5 s for its title, and never once interrupted.
- A connection that went silent (sleep, Wi-Fi change) left the turn on "thinking" until the kernel gave up; the stream
  now fails and retries after 120 s without a byte, and the connection carries keepalives. The pause before a retry
  and the retry itself stop on Esc.
- Starting offline for the first time: every prompt failed with "No model is available" for ten minutes, the typed
  text was gone, and the hidden prompt went out with the next one once the network was back. The model list is now
  fetched again from 15 s on and right when a prompt needs it, the prompt comes back into the composer, and nothing
  is sent unseen. The composer is also restored when a send fails, and through the budget gate with attachments.
- Answering the second question of a multi-question prompt could crash the UI when the first had more options.
- A permission or question asked by a subagent while you were on the home screen or another idle tab was never
  shown, and the turn waited forever. It is now shown in the nearest open session, or the root session's tab.
- The session list stayed at "Searching sessions…" and the shell output view froze until the next key while no
  session was busy.
- A panic in a background task disabled the terminal's raw mode under the running UI; the terminal is now restored
  only when the UI itself crashes, and every panic is written to the log with its location.
- Closing the terminal window or `kill` left the shells the agent had started (dev servers, test runs) running;
  the UI now shuts down the same way as on `ctrl+c`.
- The `@` file list is built off the UI thread (big trees and network disks froze the input), and background shell
  output reads only its last MiB instead of the whole file every second.
- A session could stay marked busy for the rest of the process after a turn crashed; a prompt refused because another
  process drives the session no longer goes out later from that process; a message write that raced another process
  is no longer lost silently.
- Importing 0.5.x data skips a row it cannot read instead of failing the whole import on every start.
- A formatter that hangs is killed after 60 s; MCP HTTP connections time out; a mermaid diagram the renderer cannot
  draw shows its source instead of a crash screen; a `Retry-After` header that is not a number no longer crashes.

## 1.0.2 (2026-11-08)

- The `/` and `@` popup in a session is drawn on top of the conversation again. Lines of the transcript no longer
  show through its rows, and clicks on it no longer reach what is behind it.

## 1.0.1 (2026-11-06)

- `/reset` spends a banked reset whenever you choose, after a confirm that shows how many you have, when the next
  one expires and which windows it clears. `/usage` offers the same with `r` (or a click) when your bank holds one.
- Anysola Code speaks as itself: `anysola --version` prints `Anysola Code <version>`, and requests, MCP servers and
  the model see Anysola Code instead of OpenCode. Version 1.0.1 needs the Anysola server to accept its new
  identity; 1.0.0 keeps working as before.
- New file and variable names: `anysola.json` / `anysola.jsonc` and a project `.anysola/` folder for settings,
  agents, commands, skills and themes, `ANYSOLA_*` environment variables, plans in `~/.anysola/plan` and scratch
  files in `<tmp>/anysola`. The old `opencode.json[c]`, `.opencode/`, `~/.config/opencode/` and `OPENCODE_*` names
  are still read, so nothing needs to change; where both exist, the new name wins. `anysola mcp add` writes to
  `anysola.json` unless the project already has one of the other files.

## 1.0.0 (2026-11-06)

Anysola Code is rewritten in Rust. Everything 0.5.1 does keeps working the same way; [PARITY.md](PARITY.md) lists
each feature and how it was checked.

- One small binary: about 10 MB instead of 196 MB, `anysola --version` in about 3 ms instead of 80 ms, and the TUI
  runs as one process with no background service.
- The first start imports your 0.5.x sessions, settings and sign-in. The old files are left as they were.
- Usage limits replace credits: a 5-hour and a weekly window shared with Anysola Chat, shown as percentages with
  their reset times in the status line, `/usage`, `anysola usage` and `anysola status`, with a warning at 80%. When
  a window is full, the TUI offers a banked reset and sends your prompt again; `anysola limits`, `anysola limits
  redeem` and `anysola run --use-banked-reset` do the same from the command line. `/budget` and `run --budget` now
  take a percent of the 5-hour window (budgets set in credits are not carried over), `/credits` is gone, and the
  model picker no longer shows a per-turn estimate.
- The mouse works across the TUI: tabs (click, middle-click or ✕ to close, `+` for a new session), dialogs, permission
  and question prompts, the dock, toasts and collapsible blocks. Clicking outside a dialog closes it.
- Inline image previews in the composer, in your messages and under tool results (turn them on in `/settings`), and
  the image viewer shows the image.
- Mermaid blocks are drawn as diagrams: flowcharts, sequence, state, gantt, timeline and git graphs.
- Windows: multi-line paste arrives as one paste, the clipboard keeps Turkish and other non-ASCII text, `npx` MCP
  servers and `$EDITOR` resolve through `PATHEXT`.
- npm: `@anysola/code` no longer needs its install script to run; the `anysola` command finds the platform binary
  on its own.
- Known gap: when the terminal switches between light and dark while Anysola Code is open, the theme follows on the
  next start.
- The 0.5.x TypeScript source moved to the `legacy-0.5` branch.

## 0.5.1

- The model picker says what each model is for ("Auto: Picks Haiku or Sonnet per turn", "Default", "Fastest")
  instead of repeating Anysola, and "~1 credit/turn" is singular.
- The theme setting's default reads `anysola`.
- Web search credits count toward the session total in the status line and the `anysola run` summary.
- An `install-test` workflow runs the install scripts on Linux, macOS and Windows after each release.

## 0.5.0

- New look: the ANYSOLA wordmark on the home screen and in the exit summary, the Anysola theme on the web's warm
  graphite palette with one sand accent, the directory's latest sessions under the composer, and the plan with its
  renewal date in the bottom bar.
- Web search runs through Anysola and your credits (each search asks for permission; `"websearch": false` turns it
  off). The third-party search providers are gone.
- Models: `Auto` picks Haiku for light turns and Sonnet for real work, and an `economy` variant runs a model at lower
  effort, when Anysola turns them on for your plan.
- `anysola run` ends with what it spent and the balance left. `/account` opens your account, `/feedback` opens a
  support ticket.
- CI: tokens made in Account > Apps > Code (`ANYSOLA_TOKEN`) and the `Anysola/code-action` GitHub Action for PR
  reviews and `/anysola` on issues.
- MCP sign-ins name Anysola Code, with Anysola's OAuth client metadata and callback page.
- Removed: `anysola pair`, `auth` (use `login`, `logout`, `status`; `mcp auth` for MCP servers), `api`, `mini`,
  `stats` (use `anysola usage`), `debug agents`, `debug heap-dump`; in the TUI `/pair`, `/stats`, the OpenCode
  Console limits and the release highlights. `anysola acp --login` signs in to Anysola.
- Plugins cannot add a model provider or point Anysola's models at another server.
- About 18 MB smaller.

## 0.4.0

- Install without npm: `curl -fsSL https://www.anysola.com/install | sh` (macOS, Linux) and
  `irm https://www.anysola.com/install.ps1 | iex` (Windows) install the binary from the GitHub release into
  `~/.anysola/bin`, checked against `SHA256SUMS`. `anysola update` and `anysola uninstall` know this install.

- Session budgets: `/budget <credits>`, `/budget off`, `/budget default <credits>` in the TUI and
  `anysola run --budget <credits>`; the status line shows `session spent/budget`, and a session over its budget
  asks before the next turn.
- The cost of the current turn and the session total now count streamed answers (they stayed at 0 before); the
  totals are kept across restarts.
- `/usage` and `anysola usage` show the cache hit rate.

## 0.3.2

- Links to the product page (Open docs, package homepage, web fetch user agent) use https://www.anysola.com/code.

## 0.3.1

- Fixes /usage, /credits and /devices crashing after an update; older background services are restarted.

## 0.3.0

- Status line shows credits remaining, the cost of the current turn and the session total.
- TUI commands `/credits`, `/usage` and `/devices`; CLI commands `anysola usage [--days 7|30]`, `anysola devices`
  and `anysola devices revoke <id>`.
- Banners for a low balance and for account events.
- Version check against the Anysola server, with a notice when a newer release exists, and `anysola update`.
- Traffic to upstream services disabled: models.dev, the web UI, remote tunnel and pairing are off.
- Anysola theme as the default.
- Exit summary when the TUI closes.

## 0.2.0

- Fork of OpenCode v2.2.5.
- Branding: the CLI, TUI and binary are Anysola Code / `anysola`.
- Anysola is the only provider.
- Built-in sign-in: `anysola login`, `anysola logout`, `anysola status` and a device sign-in on first run.
- Packaging as `@anysola/code` with per-platform packages; the self-updater is disabled and updates come from npm.
