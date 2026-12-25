# Anysola Code for VS Code — host <-> extension protocol (2; 1.8.0 spoke 1)

## Shape
- ONE shared host per user (all VS Code windows), detached, with its own data folder `~/.anysola-vscode`
  (never the desktop app's `~/.anysola`). Whoever needs it starts `anysola-code-host` (no arguments, serve mode);
  it holds an exclusive lock on `~/.anysola-vscode/host.lock` for its life, so a second start exits with code 3
  (and a `--stdio` start too). Other exit codes at start: 4 = refused, `~/.anysola-vscode` is a link/reparse point or
  its real path equals, contains or lies inside `~/.anysola`'s (nothing is created or changed); 5 = the host's own
  start-up checks are missing (it never serves). Messages go to stderr (`log/host-stderr.log` once the folder is
  trusted; for 4 the original stderr, since the folder is not). `anysola-code-host --version` prints the version and exits 0 without touching anything.
- First start (the data folder does not exist): it is created (Unix 0700) and the user's personal config is copied
  from `~/.anysola` (`config.json`, `AGENTS.md`, folders `agent agents mode modes command commands skill skills`;
  each file opened without following links and checked on the opened handle (a plain file with ONE link: hard links
  are skipped), copied from that handle, at most 4 MiB per file, 2000 files and 64 MiB in all, no links; never the database, preferences, tokens, worktrees or logs), with an
  `IMPORTED_FROM_DESKTOP` marker file. It also writes `desktop.json` = `{"appearance":{"theme":"system"}}` (0600, atomic) when
  none exists, so the panel follows VS Code's theme by default. `~/.anysola` is only read.
- Endpoint: once ready it writes `~/.anysola-vscode/host.json` atomically (Unix 0600):
  `{"protocol":2,"version":"…","pid":123,"endpoint":"…","token":"<64 hex>"}` and removes it (and the socket) when it
  exits. `endpoint` is a Unix socket path (`~/.anysola-vscode/host.sock`, or under a private 0700 temp dir when that
  path is longer than 100 bytes) or, on Windows, a named pipe `\\.\pipe\anysola-code-<32 hex>` (current user only,
  no remote clients). A client reads `host.json`, checks the pid is alive/connects; if it cannot connect it starts a host
  and waits for a fresh `host.json`.
- stdin/stdout of the host are the null device (the host's stderr is `~/.anysola-vscode/log/host-stderr.log`); no
  child the agent starts can reach a channel. `anysola-code-host --stdio` (tests, dev) instead serves ONE client on
  the process's own stdin/stdout (private duplicates taken before `main`), with no hello; EOF on stdin = exit 0.
- Environment (serve mode): the host removes `ELECTRON_RUN_AS_NODE`, every `VSCODE_*` and `ELECTRON_*` variable from its
  own environment at start (they belong to the first window that spawned it and must not reach every session's children).
- Signals: SIGTERM/SIGINT (Windows: Ctrl+C, Ctrl+Break, console close, shutdown) run the same exit path as below (clients
  are sent `exit`, `host.json` and the socket are removed); a second signal ends it at once. Windows: the original std
  handles are made non-inheritable.
- Lifetime (serve mode): the host exits (running the desktop's `RunEvent::Exit` path: stop setups, close terminals,
  drop cores with their SessionEnd hooks, within the same grace) when it has had no client for 30 s, counted from its
  start. Exit code 0.
- Framing: newline-delimited JSON (UTF-8), one message per line, both directions. stderr is free-form, never parsed.

## Connecting (serve mode)
- Handshake. The token NEVER goes over the connection: each side proves it knows it over the other's fresh nonce, so an
  endpoint that is not ours (a stale Windows pipe name or temp socket re-created by another user) learns nothing it
  could prove with. `proof(who, nonce) = hex(HMAC-SHA256(key = the token's bytes as written in host.json (the
  64-character string), message = who + ":" + nonce))`. Each line at most 4 KiB, each within 5 s.
  1. client: `{"hello":{"protocol":2,"nonce":"<64 hex, fresh random>"}}`. A wrong protocol (the 1.8.0 hello, which
     carried the token, included), a missing/short/non-hex nonce, or a late, malformed or oversized line closes it.
  2. host: `{"event":"challenge","payload":{"protocol":2,"proof":proof("host", client nonce),"nonce":"<64 hex>"}}`.
     The CLIENT MUST verify the proof (constant time) and drop the connection if it is wrong or missing.
  3. client: `{"auth":{"proof":proof("client", host nonce)}}`. A wrong proof closes the connection.
  4. host: `{"event":"ready","payload":{"version":"<ANYSOLA version>","protocol":2}}`, then events. The client reads
     nothing else before `ready` (a `ready` before a valid challenge is dropped) and sends no invoke before it.
  (`--stdio`: no handshake; `ready` is the first line.) Tests: `vscode/host/tests/handshake.mjs` (both OS, CI), drive.py.
- Results go only to the client that invoked (ids are per client). Events go to every connected client, in production
  order. Host requests go to the client whose invoke is running (also from the tasks and blocking calls it started);
  if that is not known, to the client that sent the latest message; with no client the request fails at once.
  (Exception: `diagnostics` goes to every client, below.) A client that leaves fails its pending requests. A client whose unsent queue passes 64 MiB is disconnected (it does not read). One answer that alone
  would not fit (a line of 64 MiB or more) is not sent: that invoke gets `{"id", "err": "The answer was too large."}` and the
  connection stays; an event that large is dropped and logged.
- A client's disconnect never stops the host's work for other clients (turns go on). Terminals are per client: the
  host remembers which client opened each (`terminal_open`'s result `id`); `terminal_write/resize/ack/close` for a
  terminal that client did not open answer `err` "No such terminal."; `terminal_close_all` closes only that client's
  terminals; when a client disconnects the host closes every terminal it opened.
- Refusals at start also cover a `~/.anysola` that is a (even dangling) link: it is resolved by reading the link
  (lexically, a few levels) and refused (exit 4) if the target equals, contains or lies inside `~/.anysola-vscode`, or
  cannot be resolved.

## Extension -> host
- Invoke a command (exactly what the window's `invoke(cmd, args)` sends in Tauri):
  `{"id": 17, "cmd": "open_session", "args": {"directory": "/w", "sessionId": "ses_1"}}`
  `args` keys are camelCase of the Rust parameter names (Tauri's default; no command in this repo uses
  `rename_all`). A missing key for an `Option<T>` parameter is `None`; `null` is `None`.
- Answer a host request: `{"re": 4, "ok": <value>}` or `{"re": 4, "err": "<message>"}`.
- Closing the connection = that window left (the host keeps serving the others).

## Host -> extension
- Command result: `{"id": 17, "ok": <value>}`; failure `{"id": 17, "err": <value>}` (the command's `Err`
  serialized; for `Answer = Result<Value, String>` that is a string). Unknown command:
  `{"id": 17, "err": "unknown command: <cmd>"}`. A panicking command answers `err` and the host keeps running.
- Event (every `emit`/`emit_to`): `{"event": "core", "payload": <value>}`. ONE writer serializes every line, so
  lines leave in the order they were produced (the window relies on `started` before the message's parts).
- Events the shim adds (no `payload`, sent to EVERY client, after the answer of the command that caused them, only when it
  succeeded): `{"event":"sessionsChanged"}` after `rename_session`, `delete_session` and `delete_all_sessions` (read the
  session list again, leave a session that is gone); `{"event":"authChanged"}` after `logout`, after `login_wait` answered
  `signedIn: true` (read `auth_status` and the account again). The extension passes both to the pages as ordinary `event` messages and
  refreshes its Sessions view / sign-in state on them.
- Host request (Rust needs VS Code): `{"req": 4, "kind": "<kind>", "args": {...}}`, answered by `{"re": 4, ...}`.
  Kinds (v1):
  - `dialog.open` `{directory: bool, multiple: bool, title?: string, defaultPath?: string, filters?: [{name, extensions[]}]}`
    -> `ok`: string path | string[] | null (cancelled).
  - `dialog.save` `{title?, defaultPath?, filters?}` -> `ok`: string path | null.
  - `opener.url` `{url}` -> `ok`: null. The extension only opens `http:`/`https:`/`mailto:` with `vscode.env.openExternal`.
  - `opener.path` `{path, reveal: bool}` -> `ok`: null (reveal = show in OS file manager; else open in VS Code).
  - `notify` `{title, body}` -> `ok`: null. The extension does NOT show it: the agent's own notifications duplicated the
    extension's and ignored `anysola.notifyWhenDone`. The one notification is the extension's (see the end of this file).
  - `diagnostics` `{path, sha256, length}` -> `ok`: `null` (unknown) | `{diagnostics: [{line, col, severity, message, source?}]}`.
    After the agent's `edit`/`write` of a file inside the folder it works in (and with `"lsp"` not `false`), the host asks
    VS Code what it shows as Problems for it; when VS Code has none to show or cannot say, the agent's own language-server path
    runs. `path` is the file's real path (a Windows host may send `\\?\C:\...`; the extension strips it), `sha256` the hex SHA-256
    of the written text's UTF-8 bytes (no byte-order mark), `length` its length in UTF-16 code units (what
    `TextDocument.getText().length` counts); the text itself is never sent. The request goes to EVERY connected client at
    once (a tool call inside a turn does not reliably carry the client that started it). A valid `{diagnostics: [...]}` with
    items (Problems) wins at once. Answers of `null`, an error, anything else, or from a client that left count for nothing;
    when nothing wins the answer is unknown. (The host would hold an empty list, "clean", until EVERY window has answered and
    return nothing at the deadline while one still owes an answer; the extension never sends one, see below.) A window answers
    `null` at once when it does not own the file. The host stops waiting after 4 s; silence is unknown, never "clean" (its
    waiting entries are removed, also when the request is cancelled). Items are `line`/`col` 1-based, `severity` `"error"` |
    `"warning"`, `message`, optional `source`; malformed items are dropped, at most 200 items and 2000 characters of a message
    are read (the agent's block adds its own caps and escaping, and cuts a message at its first line break, as for a language
    server), and a non-empty list with no valid item is not trusted.
    The extension answers `null` unless: the path is absolute, contains no backslash (off Windows), is not a notebook
    (`.ipynb`) and is not sensitive either as given or by its realpath; its realpath lies inside one of this window's
    `file:` folders (both sides resolved with `fs.realpathSync.native`, verbatim prefixes removed, case-insensitive on
    Windows) and is not itself the folder; and a document VS Code ALREADY HAS LOADED (`workspace.textDocuments`, `file:`
    scheme) has that real path. Nothing is opened (no `openTextDocument`, no editor, nothing shown), and nothing is re-spelled
    after it is resolved: the loaded document's own `uri` is used for `getDiagnostics` and for matching update events. Then
    the document must not be dirty and its text must match `length` and `sha256` within 1.5 s (VS Code reloads a clean
    document after the file event), and a diagnostics update for it must arrive AFTER the match. The extension subscribes
    before it checks, and collects updates until its learned wait for this kind of file (language, in a tab or not) has passed
    since the match (twice the upper median of the last 8 times-to-quiet, i.e. the last update seen, plus 300 ms, 0.8 to 2.5 s; 2.5 s
    with no history), extended by 300 ms per new update (at most 5 times), so a fast provider's empty list never decides
    before a slower provider's. A kind that never produced an update and missed twice in a row is answered `null` at once,
    except on every 10th request, which waits for real. Only then it reads `languages.getDiagnostics(doc.uri)`, keeps Error and
    Warning only, and checks again that the document is unchanged and clean. **The extension answers only Problems or `null`:
    no Errors or Warnings after the wait is `null`, never an empty list.** A slow provider's error can land after the wait, so
    "none yet" is not "clean", and `null` keeps the language-server fallback running (for the model the two look the same:
    no block). After answering, the extension keeps listening for that document's updates until 2.5 s from the match (one
    passive listener per document; it never delays an answer) and records the time to the last update of this write, so the learned wait grows when a slower provider exists and the next edit's wait covers it. It stops counting once the document no longer holds the written text (a newer edit, the user typing), and the learned wait
    uses the upper median of the last 8 times, so an occasional unrelated late update cannot pin it at the cap while a
    consistently slow provider still raises it; a newer request for the same document replaces it, and what it saw before that request began is still
    recorded. The whole request is capped at 3.5 s. A miss, a
    timeout or a skip only ever gives `null`. Limit: VS Code's diagnostics carry no document version, so a slow provider's
    update for an EARLIER edit can still count as the update for this one.
  - `exit` `{code}` -> no answer needed; sent to EVERY client; the host runs its exit path and exits (from
    `AppHandle::exit`/`restart`, e.g. the desktop's `quit`).

## Webview <-> extension (postMessage), mirrors the above
- webview -> ext: `{t: "invoke", id, cmd, args}` (only the commands in `extension/src/allow.ts`, which
  `test/allow.test.ts` keeps equal to the `invoke("...")` calls in `vscode/panel/src`; any other answers `err` "Not available here."; a
  `prompt` / `run_command` whose `request.place` is not exactly `"folder"` (absent or null included: the host reads a missing place as a new worktree) is refused the same way); ext -> webview: `{t: "result", id, ok}` / `{t: "result", id, err}`.
- ext -> webview: `{t: "event", event, payload}` (broadcast to every open Anysola webview).
- webview -> ext: `{t: "opener.url", id, url}` answered with `{t: "result", id, ok|err}` (http, https and mailto only).
- ext -> webview: `{t: "windowFocused"}`: the VS Code window has focus again; the page reads the account again while no plan
  (or a refusal of the account) is what stops sending.
- ext -> webview: `{t: "focus"}`: the chat was opened or focused by a command (the keybinding, the status bar, the editor
  title button, "New Session", "Open" on a notification, a click in the Sessions view): put the cursor in the message box.
  It follows any `newSession` / `openSession` / `mention` / `account` message sent for the same command, and is queued with
  them for a page that is not showing.
- ext -> webview: `{t: "host", state: "starting" | "ready" | "crashed", message?}`.
- Ids are per-webview; the extension maps them to host ids.

## Commands the extension answers itself (never forwarded)
- `editors` -> one entry meaning "VS Code" (same JSON shape the host returns); `open_in_editor {directory, path, line}`
  -> opens the file in VS Code at that line. `update_check` -> "no update" shape; `update_install` -> err.
  (Updates come from the Marketplace; the bundled host matches the extension version.)

## The chat panel (`vscode/panel`) and the extension's own messages
The chat panel is the only webview (`vscode/panel`, a small React app on VS Code's theme variables: the `anysola.chat` view
in the secondary side bar, and the same page in an editor tab). It is not kept alive while hidden (no
`retainContextWhenHidden`): when shown again it loads, says `hello`, and reads its session, pending asks and project
trust from the host; the draft, mode and unsent model come back from `getState`. The page speaks the same
`invoke` / `result` / `event` / `host` messages and these on top (validated; anything else is dropped; `terminal_*`
commands are refused):
- webview -> ext: `{t:"hello"}` (as above; the extension then sends `context` and anything queued for the chat),
  `{t:"cmd", name}` with `name` one of `openTab | showLog | restart | openFolder | openSettings | openConfig | openInstructions |
  managePermissions | deleteAllSessions` (a fixed list of our own commands), and `{t:"cmd", name:"renameSession", sessionId}`
  (only this command reads `sessionId`; it must be a session of this window's folder, else nothing happens; VS Code's input
  box then asks for the name and the extension calls `rename_session`),
  `{t:"pickImages", id}` answered with `{t:"result", id, ok: Attachment[]}` (`Attachment = {mime, data: base64, name}`):
  VS Code's file dialog (PNG, JPEG, GIF, WebP), read by the extension (the page never names a path). Over 5 MiB, not an image by
  its first bytes (the type comes from the bytes, not the name) or beyond 10: refused, and a VS Code warning names them while
  the good ones are still returned. A cancelled dialog is `ok: []`,
  `{t:"draftImages", images}` (one way): the draft's images, kept in memory per page (the view and each tab apart) while it is
  hidden; at most 10, each `data` up to 7.5 MB, `mime` one of the four types, anything else is dropped; an empty list clears it;
  gone when the page is closed or when `auth_status` says signed out (all kept lists are dropped),
  `{t:"droppedUris", id, uris: string[]}` answered with `{t:"result", id, ok: string | null}`: files or folders dragged from
  the Explorer or editor tabs (`text/uri-list`, at most 50, parsed strictly, only this window's scheme and authority; paths are resolved with `realpath`, so a link or `..` that leaves the folder counts as outside; `.ssh`, `.aws`, `.gnupg`, `.kube`, `.docker`, `.azure`, `.config/gcloud` count as secret; a backslash path (or UNC on Windows) is ignored; a path with a `"` is not added, with a warning). The
  answer is the mention text (`@src/a.ts @src/lib/`, paths relative to the folder, `@"a b"` with spaces, folders end in `/`),
  or null. Files outside the folder and key or credentials files are not added silently: a VS Code modal lists them and asks;
  "no" leaves them out,
  `{t:"confirm", id, message, action, detail?}` answered with `{t:"result", id, ok:true|false}`: a VS Code modal (the page has
  no dialog of its own; used for "Use a reset", "Revoke" and the like),
  `{t:"openDiff", id, requestId, sessionId, rootId?, directory, files:[{file, patch, status}]}` answered with
  `{t:"result", id, ok:null}` or `{t:"result", id, err:"<why not>"}`: opens VS Code's native diff (file on disk against the
  patch's hunks applied to it; `directory` must lie in this window's workspace) with Accept / Reject in the editor title; they
  answer `reply_permission` (`once` / `reject`) for that request. The diff closes when the request is answered anywhere or its
  turn ends.
- ext -> webview: `{t:"context", file, abs, selection:{start,end}|null}` (active editor, debounced; `file` relative to the
  folder; lines 1-based), `{t:"mention", text}` ("Add Selection to Chat", `Alt+K`), `{t:"openSession", sessionId}` and
  `{t:"newSession"}` (the Sessions tree in the activity bar), `{t:"account"}` (opens the Account and Usage page),
  `{t:"settings", defaultMode, defaultModel, attachEditorContext}` (the `anysola.*` settings: at `hello` and on every change;
  `defaultMode` and `defaultModel` are application-scoped, a repository's settings never set them) and
  `{t:"sessions", removed?: string[] | "all"}` (a session was renamed or deleted from the tree: read the list again, leave a
  removed one),
  `{t:"draftImages", images}` (after `hello`, when the extension kept images for this page: the page puts them back in the
  draft; sent only when the list is not empty). Add to Chat (`anysola.addFile`, Explorer and editor tab menus) sends
  `{t:"mention", text}` built like `droppedUris`.

## What VS Code shows itself (no webview)
- Views in the activity bar container: `anysola.sessions` (rename / delete as item actions) and `anysola.mcp` (`mcp_list`,
  refreshed on the host's `mcp`, `trust` and `hooks` events and when a config file is saved; Enable / Disable `mcp_enable`,
  Retry `mcp_retry`, Sign in `mcp_sign_in` + `mcp_sign_in_wait` with a cancellable progress, Sign out `mcp_sign_out`).
  Commands that take a tree row check it against the tree's own rows.
- Files: "Open Config" / "Open Personal Instructions" open `~/.anysola-vscode/config.json` / `AGENTS.md` (made empty if missing, after
  the host has made its folder); `schemas/config.schema.json` validates the config files (`additionalProperties: true`).
- Session rows also have "Export Session…" (`export_session`, the host's save dialog is answered by the extension) and the
  Sessions view title has "Import Session…" (`import_session` for this folder, then the session opens in the chat).
- Quick picks and modals: "Manage Saved Permissions" (`permissions`, `permission_forget`, `permission_forget_all`), "Delete All
  Sessions" (`delete_all_sessions`), the rename / delete of one session (`rename_session`, `delete_session`).
- `anysola.notifyWhenDone`: the ONE "finished" notification, on the host's `done` event, shown by the window that has the
  session's folder, only while VS Code is not focused and only when the setting is on, once per `done`, with an "Open" action that opens
  the session in the chat. (Two windows on the same folder each show it.)
- `anysola.notifyWhenWaiting` (default on): a notification when a session needs an answer, from the core events the extension sees
  (`permission`, `question`, `form`, and a `trust` event after which the host's `trust` still lists an undecided item); only while VS Code
  is not focused, only in the window whose folder the request is in, once per request (until it is answered), with an "Open" action.
- Welcome texts of the two views switch on context keys the extension sets: `anysola.hasFolder` (a local folder is open),
  `anysola.hostState` (`starting` | `ready` | `crashed`), `anysola.signedOut` (`auth_status` said `signedIn: false` without a `fault`), `anysola.updating` (starting, with a version-mismatch message: the welcome says the previous agent must stop first). A view that cannot read its
  list shows the error as its message line. The status bar item and the keybinding (`Ctrl+Esc` Linux,
  `Ctrl+Shift+Q` Windows) open the chat; the status bar item exists only in a window with a folder.
