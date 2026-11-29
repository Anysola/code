import { existsSync } from "node:fs"
import { homedir } from "node:os"
import * as path from "node:path"

import * as vscode from "vscode"

import { Host, InvokeError, RestartGate, type HostAnswer, type HostRequest } from "./host.ts"
import { handleHostRequest, intercept } from "./requests.ts"
import { webviewHtml } from "./html.ts"
import { DiffView, type DiffAsk } from "./diffview.ts"
import type { PatchFile } from "./patch.ts"
import { inside, isSensitive, samePath } from "./paths.ts"

// Two pages share the host: the chat panel written for VS Code (vscode/panel: the `anysola.chat` view
// in the secondary side bar, and the same page in an editor tab) and the desktop's whole window
// (vscode/webview: "Open Full View", for settings, usage, MCP, hooks, trust and Review).
const CHAT_VIEW = "anysola.chat"
const TAB_TYPE = "anysola.tab"
const FULL_TYPE = "anysola.full"
type State = "starting" | "ready" | "crashed"
type Kind = "full" | "native"
type Holder = vscode.WebviewPanel | vscode.WebviewView

let out: vscode.OutputChannel
let host: Host | null = null
let state: State = "starting"
let stateMessage: string | undefined
let context: vscode.ExtensionContext
/** Every open page: the view, the tabs, the full view. */
const surfaces = new Map<Holder, Kind>()
/** Native pages that said hello (can take `context` and `mention`). */
const listening = new Set<Holder>()
/** Messages for the chat page that was not loaded yet: it takes them with its hello. */
const toChatLater: unknown[] = []
let sessionsTree: SessionsTree
const activatedAt = Date.now()
/** The native page the user touched last: where "Add Selection" and the sessions tree send. */
let lastNative: Holder | null = null
let diffs: DiffView
const gate = new RestartGate(60_000)
let statusItem: vscode.StatusBarItem

export function activate(ctx: vscode.ExtensionContext): void {
  context = ctx
  out = vscode.window.createOutputChannel("Anysola Code")
  ctx.subscriptions.push(out)

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusItem.text = "Anysola"
  statusItem.tooltip = "Open Anysola Code"
  statusItem.command = "anysola.open"
  statusItem.show()
  ctx.subscriptions.push(statusItem)

  diffs = new DiffView(async (directory, requestId, reply) => {
    if (!host) throw new Error("Anysola Code is not running.")
    await host.invoke("reply_permission", { directory, requestId, reply })
  })
  diffs.register(ctx)
  trackEditor(ctx)
  sessionsTree = new SessionsTree()
  const treeView = vscode.window.createTreeView("anysola.sessions", { treeDataProvider: sessionsTree })
  ctx.subscriptions.push(
    treeView,
    sessionsTree,
    // The activity bar icon opens the chat in the secondary side bar, as a click on a session does.
    // Not at startup, when VS Code only restores a side bar that was open.
    treeView.onDidChangeVisibility((e) => {
      if (e.visible && Date.now() - activatedAt > 5000) void vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
    })
  )

  // None of these takes an argument: another extension can run any registered command, so none
  // may carry an invoke or a prompt in.
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      CHAT_VIEW,
      { resolveWebviewView: (view) => setup(view, "native") },
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.commands.registerCommand("anysola.open", () => void vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)),
    vscode.commands.registerCommand("anysola.openNewWindow", () => createPanel("native")),
    vscode.commands.registerCommand("anysola.openFull", () => {
      const existing = [...surfaces].find(([h, k]) => k === "full" && "reveal" in h)?.[0] as vscode.WebviewPanel | undefined
      if (existing) existing.reveal(existing.viewColumn ?? vscode.ViewColumn.Active)
      else createPanel("full")
    }),
    vscode.commands.registerCommand("anysola.addSelection", () => void addSelection()),
    vscode.commands.registerCommand("anysola.newSession", () => void sendToChat({ t: "newSession" })),
    // The argument is only ever a row of our own tree: anything else is not a session of this folder.
    vscode.commands.registerCommand("anysola.openSession", (id: unknown) => {
      if (typeof id === "string" && sessionsTree.has(id)) void sendToChat({ t: "openSession", sessionId: id })
    }),
    vscode.commands.registerCommand("anysola.restartHost", () => void restart("reconnect asked for")),
    // The full view opens its own palette on Ctrl+K; VS Code would also start a Ctrl+K chord and swallow the next key.
    vscode.commands.registerCommand("anysola.swallowKey", () => {}),
    vscode.commands.registerCommand("anysola.showLog", () => out.show(true)),
    vscode.window.registerWebviewPanelSerializer(TAB_TYPE, {
      async deserializeWebviewPanel(panel) {
        setup(panel, "native")
      },
    }),
    vscode.window.registerWebviewPanelSerializer(FULL_TYPE, {
      async deserializeWebviewPanel(panel) {
        setup(panel, "full")
      },
    })
  )
}

export async function deactivate(): Promise<void> {
  const h = host
  host = null
  // Only our connection ends: the host is shared and exits by itself 30 s after its last window.
  await h?.stop()
}

function broadcast(message: unknown): void {
  for (const h of surfaces.keys()) void h.webview.postMessage(message)
}

function toNative(message: unknown): void {
  for (const h of listening) void h.webview.postMessage(message)
}

function setState(next: State, message?: string): void {
  state = next
  stateMessage = message
  broadcast({ t: "host", state, ...(message ? { message } : {}) })
}

function hostBinary(): string {
  const name = process.platform === "win32" ? "anysola-code-host.exe" : "anysola-code-host"
  // The override exists for developing the extension. It is never a setting: a workspace
  // setting that names a binary would be code execution for whoever opens the folder.
  const dev = context.extensionMode === vscode.ExtensionMode.Development ? process.env.ANYSOLA_CODE_HOST : undefined
  return dev || path.join(context.extensionPath, "bin", name)
}

let mismatchShown = false

function startHost(): void {
  if (host?.alive) return
  const binary = hostBinary()
  setState("starting")
  if (!existsSync(binary)) {
    out.appendLine(`The agent binary is missing: ${binary}`)
    setState("crashed", "The agent is missing from this install.")
    return
  }
  const mine = new Host({
    binary,
    home: homedir(),
    onMismatch: (running, bundled) => {
      out.appendLine(`A running agent is ${running}, this extension has ${bundled}.`)
      setState("starting", "Waiting for the other Anysola Code windows to close.")
      if (mismatchShown) return
      mismatchShown = true
      void vscode.window.showInformationMessage(
        "Anysola Code was updated. Close the other VS Code windows that use it (or reload them) to start the new version."
      )
    },
    onEvent: (event, payload) => {
      if (host !== mine) return
      broadcast({ t: "event", event, payload })
      diffs.onEvent(event, payload)
      sessionsTree.onEvent(payload)
    },
    onRequest: (request) => answer(request),
    onLog: (text) => out.append(text.endsWith("\n") ? text : text + "\n"),
    onExit: ({ requested, message }) => {
      // A host we replaced or stopped (restart, deactivate) is no longer `host`.
      if (host !== mine) return
      out.appendLine(message)
      setState("crashed", message)
      // The host asking to exit (an update restart, say) is not a crash: nothing to restart.
      if (!requested) void crashed()
    },
  })
  host = mine
  mine.ready.then(
    () => {
      if (host !== mine) return
      mismatchShown = false
      out.appendLine(`Agent ready (${mine.version ?? "unknown version"}).`)
      setState("ready")
      sessionsTree.refresh()
    },
    () => {}
  )
  void mine.start()
}

async function restart(why: string): Promise<void> {
  out.appendLine(`Connecting to the agent again: ${why}.`)
  const old = host
  if (old) {
    host = null
    await old.stop()
  }
  startHost()
}

async function crashed(): Promise<void> {
  if (gate.allow(Date.now())) {
    out.appendLine("Starting the agent again (one automatic restart per minute).")
    await restart("it stopped")
    return
  }
  const pick = await vscode.window.showErrorMessage("Anysola Code stopped.", "Restart", "Show Log")
  if (pick === "Restart") await restart("restart asked for")
  else if (pick === "Show Log") out.show(true)
}

function answer(request: HostRequest): Promise<HostAnswer> {
  return handleHostRequest(request)
}

function createPanel(kind: Kind): vscode.WebviewPanel {
  const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Active
  const panel = vscode.window.createWebviewPanel(
    kind === "native" ? TAB_TYPE : FULL_TYPE,
    "Anysola Code",
    { viewColumn: column, preserveFocus: false },
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [rootOf(kind)] }
  )
  setup(panel, kind)
  return panel
}

function rootOf(kind: Kind): vscode.Uri {
  return vscode.Uri.joinPath(context.extensionUri, kind === "native" ? "panel" : "webview")
}

function page(holder: Holder, kind: Kind): string {
  try {
    return webviewHtml(holder.webview, rootOf(kind), workspaceFolder(), kind === "native")
  } catch (e) {
    out.appendLine(`The window is missing from this install: ${(e as Error).message}`)
    return "<!doctype html><body>Anysola Code is missing its window files. Reinstall the extension.</body>"
  }
}

function setup(holder: Holder, kind: Kind): void {
  holder.webview.options = { enableScripts: true, localResourceRoots: [rootOf(kind)] }
  if ("iconPath" in holder) holder.iconPath = vscode.Uri.joinPath(context.extensionUri, "icon.png")
  holder.webview.html = page(holder, kind)
  surfaces.set(holder, kind)
  // Only messages from this page's own webview reach this handler.
  holder.webview.onDidReceiveMessage((m: unknown) => {
    if (kind === "native") lastNative = holder
    void onMessage(holder, kind, m)
  })
  if ("onDidChangeViewState" in holder) holder.onDidChangeViewState((e) => e.webviewPanel.active && kind === "native" && (lastNative = holder))
  holder.onDidDispose(() => {
    surfaces.delete(holder)
    listening.delete(holder)
    if (lastNative === holder) lastNative = null
    void closeTerminals(holder)
  })
  startHost()
}

/**
 * The host is shared by every VS Code window, but each panel's embedded terminals are its own: the
 * window closes "all" terminals when it loads, which must not end another panel's.
 */
const panelTerminals = new WeakMap<Holder, Set<string>>()

function terminalsOf(panel: Holder): Set<string> {
  let ids = panelTerminals.get(panel)
  if (!ids) panelTerminals.set(panel, (ids = new Set()))
  return ids
}

async function closeTerminals(panel: Holder): Promise<void> {
  const ids = [...terminalsOf(panel)]
  terminalsOf(panel).clear()
  await Promise.all(ids.map((id) => host?.invoke("terminal_close", { id }).catch(() => undefined)))
}

/** Terminal calls kept to the panel's own terminals; `undefined`: forward as is. */
async function terminalScope(
  panel: Holder,
  cmd: string,
  args: Record<string, unknown>
): Promise<{ ok: unknown } | { err: unknown } | undefined> {
  if (cmd === "terminal_close_all") {
    await closeTerminals(panel)
    return { ok: null }
  }
  if (["terminal_write", "terminal_resize", "terminal_ack", "terminal_close"].includes(cmd)) {
    if (typeof args.id !== "string" || !terminalsOf(panel).has(args.id)) return { err: "No such terminal." }
    if (cmd === "terminal_close") terminalsOf(panel).delete(args.id)
  }
  return undefined
}

const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v)
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

async function onMessage(panel: Holder, kind: Kind, m: unknown): Promise<void> {
  if (!isObject(m) || typeof m.t !== "string") return
  const reply = (id: number, r: { ok: unknown } | { err: unknown }) => void panel.webview.postMessage({ t: "result", id, ...r })
  switch (m.t) {
    case "reload":
      // A new nonce makes the html differ, so VS Code rebuilds the page (the window reloads after a host restart).
      panel.webview.html = page(panel, kind)
      return
    case "hello":
      void panel.webview.postMessage({ t: "host", state, ...(stateMessage ? { message: stateMessage } : {}) })
      if (kind === "native") {
        listening.add(panel)
        void panel.webview.postMessage(contextMessage())
        for (const queued of toChatLater.splice(0)) void panel.webview.postMessage(queued)
      }
      return
    case "cmd": {
      // A fixed list of our own commands, nothing the page can name.
      const names: Record<string, string> = { openFull: "anysola.openFull", restart: "anysola.restartHost", openFolder: "workbench.action.files.openFolder", openTab: "anysola.openNewWindow", showLog: "anysola.showLog" }
      if (kind === "native" && typeof m.name === "string" && Object.hasOwn(names, m.name)) void vscode.commands.executeCommand(names[m.name]!)
      return
    }
    case "openDiff": {
      if (kind !== "native" || !isId(m.id)) return
      const ask = parseDiff(m)
      reply(m.id, ask ? (await diffs.open(ask).then((e) => (e ? { err: e } : { ok: null }))) : { err: "Bad request." })
      return
    }
    case "invoke": {
      if (!isId(m.id) || typeof m.cmd !== "string" || m.cmd.length === 0 || m.cmd.length > 128) return
      if (m.args !== undefined && m.args !== null && !isObject(m.args)) return reply(m.id, { err: "Bad arguments." })
      const id = m.id
      const args = (m.args ?? {}) as Record<string, unknown>
      try {
        const own = await intercept(m.cmd, args)
        if (own) return reply(id, own)
        if (!host) return reply(id, { err: "Anysola Code is not running." })
        const scoped = await terminalScope(panel, m.cmd, args)
        if (scoped) return reply(id, scoped)
        const ok = await host.invoke(m.cmd, args)
        if (m.cmd === "terminal_open" && isObject(ok) && typeof ok.id === "string") {
          // A panel closed while its terminal was opening: the terminal goes too.
          if (surfaces.has(panel)) terminalsOf(panel).add(ok.id)
          else void host.invoke("terminal_close", { id: ok.id }).catch(() => undefined)
        }
        reply(id, { ok })
      } catch (e) {
        reply(id, { err: e instanceof InvokeError ? e.value : e instanceof Error ? e.message : String(e) })
      }
      return
    }
    case "dialog.open":
    case "opener.url": {
      if (!isId(m.id)) return
      const request: HostRequest =
        m.t === "dialog.open"
          ? { req: 0, kind: "dialog.open", args: isObject(m.options) ? m.options : {} }
          : { req: 0, kind: "opener.url", args: { url: m.url } }
      reply(m.id, await handleHostRequest(request))
      return
    }
  }
}

/** The window's folder (the first of a multi-root workspace): local files only. */
function workspaceFolder(): string | null {
  const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === "file")
  return folder ? folder.uri.fsPath : null
}

const str = (v: unknown, max = 4096): v is string => typeof v === "string" && v.length > 0 && v.length <= max

function parseDiff(m: Record<string, unknown>): DiffAsk | null {
  if (!str(m.requestId, 256) || !str(m.sessionId, 256) || !str(m.directory) || !Array.isArray(m.files) || m.files.length === 0) return null
  const files: PatchFile[] = []
  for (const f of m.files.slice(0, 16)) {
    if (!isObject(f) || !str(f.file) || typeof f.patch !== "string" || f.patch.length > 4 * 1024 * 1024) return null
    if (f.status !== "added" && f.status !== "modified" && f.status !== "deleted") return null
    files.push({ file: f.file, patch: f.patch, status: f.status })
  }
  return {
    requestId: m.requestId,
    sessionId: m.sessionId,
    rootId: str(m.rootId, 256) ? m.rootId : null,
    directory: m.directory,
    files,
  }
}

// ---------------------------------------------------------------- the editor the chat panel sees

type Selection = { start: number; end: number } | null
/** `auto`: the file may go with a message on its own (inside the folder, not a key or credentials file). */
let lastEditor: { file: string; abs: string; selection: Selection; auto: boolean } | null = null

function describe(editor: vscode.TextEditor): typeof lastEditor {
  const uri = editor.document.uri
  if (uri.scheme !== "file") return null
  const folder = workspaceFolder()
  let file = uri.fsPath
  let within = false
  if (folder && inside(folder, uri.fsPath)) {
    const rel = path.relative(folder, uri.fsPath)
    if (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)) {
      file = rel.split(path.sep).join("/")
      within = true
    }
  }
  const sel = editor.selection
  let selection: Selection = null
  if (!sel.isEmpty) {
    // A selection that ends at the start of a line does not include that line.
    const end = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1
    selection = { start: sel.start.line + 1, end }
  }
  return { file, abs: uri.fsPath, selection, auto: within && !isSensitive(uri.fsPath) }
}

function contextMessage(): unknown {
  return { t: "context", ...(lastEditor ?? { file: null, abs: null, selection: null, auto: true }) }
}

function trackEditor(ctx: vscode.ExtensionContext): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const update = (editor: vscode.TextEditor | undefined) => {
    // A webview taking focus makes the active editor undefined: the last file stays.
    if (!editor) return
    const next = describe(editor)
    if (!next) return
    lastEditor = next
    clearTimeout(timer)
    timer = setTimeout(() => toNative(contextMessage()), 120)
  }
  update(vscode.window.activeTextEditor)
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(update),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor === vscode.window.activeTextEditor) update(e.textEditor)
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (lastEditor && lastEditor.abs === doc.uri.fsPath && !vscode.window.visibleTextEditors.some((ed) => ed.document === doc)) {
        lastEditor = null
        toNative(contextMessage())
      }
    }),
    { dispose: () => clearTimeout(timer) }
  )
}

/** "Add Selection to Chat": the mention goes into the chat panel's message box, which then takes focus. */
async function addSelection(): Promise<void> {
  const editor = vscode.window.activeTextEditor
  const now = editor ? describe(editor) : lastEditor
  if (!now) return
  const sel = now.selection
  const mention = `@${now.file}${sel ? ` (lines ${sel.start}${sel.end > sel.start ? `-${sel.end}` : ""})` : ""} `
  await sendToChat({ t: "mention", text: mention })
}

/** Brings the chat up (the page the user used last, else the side bar view) and hands it a message: to that page only. */
async function sendToChat(message: unknown): Promise<void> {
  const target = lastNative && listening.has(lastNative) ? lastNative : [...listening][0]
  if (target) {
    if ("reveal" in target) target.reveal(undefined, false)
    else await vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
    void target.webview.postMessage(message)
    return
  }
  // No page loaded yet: the view that is about to load takes it with its hello.
  toChatLater.push(message)
  await vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
}

// ---------------------------------------------------------------- the sessions of this folder

type Row = { id: string; title: string; updated: number }

class SessionsTree implements vscode.TreeDataProvider<Row>, vscode.Disposable {
  private rows: Row[] = []
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.emitter.event
  private timer: ReturnType<typeof setTimeout> | undefined

  has(id: string): boolean {
    return this.rows.some((r) => r.id === id)
  }

  getTreeItem(r: Row): vscode.TreeItem {
    const item = new vscode.TreeItem(r.title || "Untitled", vscode.TreeItemCollapsibleState.None)
    item.id = r.id
    item.description = ago(r.updated)
    item.iconPath = new vscode.ThemeIcon("comment")
    item.tooltip = `${r.title || "Untitled"}\n${new Date(r.updated).toLocaleString()}`
    item.command = { command: "anysola.openSession", title: "Open Session", arguments: [r.id] }
    return item
  }

  getChildren(): Row[] {
    return this.rows
  }

  onEvent(payload: unknown): void {
    const type = isObject(payload) ? payload.type : undefined
    if (["created", "title", "done", "failed", "settled", "interrupted"].includes(type as string)) this.refreshSoon()
  }

  private refreshSoon(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.refresh(), 600)
  }

  refresh(): void {
    const folder = workspaceFolder()
    if (!host || !folder) return
    const same = (a: string) => samePath(a, folder)
    host.invoke("sessions", {}).then(
      (all) => {
        if (!Array.isArray(all)) return
        this.rows = all
          .filter((r): r is Record<string, unknown> => isObject(r) && typeof r.id === "string" && typeof r.directory === "string" && same(r.directory))
          .map((r) => ({ id: r.id as string, title: typeof r.title === "string" ? r.title : "", updated: typeof r.updated === "number" ? r.updated : 0 }))
          .sort((a, b) => b.updated - a.updated)
        this.emitter.fire()
      },
      () => undefined
    )
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.emitter.dispose()
  }
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86400) return `${Math.floor(s / 3600)} h`
  return `${Math.floor(s / 86400)} d`
}
