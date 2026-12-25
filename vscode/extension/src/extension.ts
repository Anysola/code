import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { realpath } from "node:fs/promises"
import { homedir } from "node:os"
import * as path from "node:path"

import * as vscode from "vscode"

import { Host, InvokeError, RestartGate, type HostAnswer, type HostRequest } from "./host.ts"
import { handleHostRequest, intercept } from "./requests.ts"
import { webviewHtml } from "./html.ts"
import { DiffView, type DiffAsk } from "./diffview.ts"
import type { PatchFile } from "./patch.ts"
import { inside, isSensitive, samePath } from "./paths.ts"
import { McpTree } from "./mcp.ts"
import { refusal } from "./allow.ts"
import { IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, plainName, sniffImage, validDraft, type Attachment } from "./images.ts"
import { hasDotDot, joinMentions, mentionFor, mentionOf, oddPath, unquotable, type Mention } from "./mentions.ts"

// The only webview is the chat panel (vscode/panel): the `anysola.chat` view in the secondary side bar, and the
// same page in an editor tab. Everything else (settings, config, MCP servers, saved permissions, data) is VS Code's own UI.
// Nothing starts at activation: the host starts when the chat or a tree view is first shown, or a command needs it.
const CHAT_VIEW = "anysola.chat"
const TAB_TYPE = "anysola.tab"
type State = "starting" | "ready" | "crashed"
type Holder = vscode.WebviewPanel | vscode.WebviewView

let out: vscode.OutputChannel
let host: Host | null = null
let state: State = "starting"
let stateMessage: string | undefined
let context: vscode.ExtensionContext
/** Every open page: the view and the tabs. */
const surfaces = new Set<Holder>()
/** Pages that said hello and are showing (can take `context` and `mention`); a hidden page is gone and says hello again. */
const listening = new Set<Holder>()
/** Messages for a chat page that is not showing: it takes them with its next hello. */
const queued = new WeakMap<Holder, unknown[]>()
/** Messages sent while no chat page was showing at all: the side bar view, which is then opened, takes them with its hello. */
const toViewLater: unknown[] = []
let sessionsTree: SessionsTree
let mcpTree: McpTree
const activatedAt = Date.now()
/** The page the user touched last: where "Add Selection" and the sessions tree send. */
let lastNative: Holder | null = null
let diffs: DiffView
/** The draft's images of each page (the view, each tab): a hidden page is destroyed and asks for them at its next hello. */
const draftImages = new Map<Holder, Attachment[]>()
const gate = new RestartGate(60_000)
let statusItem: vscode.StatusBarItem
let sessionsView: vscode.TreeView<unknown>
let mcpView: vscode.TreeView<unknown>

export function activate(ctx: vscode.ExtensionContext): void {
  context = ctx
  out = vscode.window.createOutputChannel("Anysola Code")
  ctx.subscriptions.push(out)

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusItem.text = "Anysola"
  statusItem.tooltip = "Open Anysola Code"
  statusItem.command = "anysola.open"
  ctx.subscriptions.push(statusItem)
  setContext("anysola.hostState", state)
  setContext("anysola.signedOut", false)
  setContext("anysola.updating", false)
  folderChanged()
  ctx.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(folderChanged))

  diffs = new DiffView(async (directory, requestId, reply) => {
    if (!host) throw new Error("Anysola Code is not running.")
    await host.invoke("reply_permission", { directory, requestId, reply })
  })
  diffs.register(ctx)
  trackEditor(ctx)
  sessionsTree = new SessionsTree()
  mcpTree = new McpTree({
    invoke: async (cmd, args) => (await ready()).invoke(cmd, args),
    folder: workspaceFolder,
    ensure: startHost,
    confirm,
    report: (message) => {
      mcpView.message = message
    },
  })
  const treeView = vscode.window.createTreeView("anysola.sessions", { treeDataProvider: sessionsTree })
  sessionsView = treeView
  mcpView = vscode.window.createTreeView("anysola.mcp", { treeDataProvider: mcpTree })
  ctx.subscriptions.push(
    treeView,
    sessionsTree,
    mcpTree,
    mcpView,
    // The activity bar icon opens the chat in the secondary side bar, as a click on a session does.
    // Not at startup, when VS Code only restores a side bar that was open.
    treeView.onDidChangeVisibility((e) => {
      if (e.visible && Date.now() - activatedAt > 5000) void vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("anysola")) toNative(settingsMessage())
    }),
    // A request that came while this window had focus is announced once the user leaves it unanswered.
    vscode.window.onDidChangeWindowState((w) => {
      if (!w.focused) announcePending()
      // Back from the browser, where a plan may have been bought.
      else toNative({ t: "windowFocused" })
    }),
    // A saved config file is read by the agent at its next step; the servers view reads it now.
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (isAgentConfig(doc.uri.fsPath)) configSaved()
    })
  )

  // Commands that take an argument take one of our own tree rows and check it: another extension can run any
  // registered command, so none may carry an invoke or a prompt in.
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(CHAT_VIEW, { resolveWebviewView: (view) => setup(view) }),
    vscode.commands.registerCommand("anysola.open", () => void sendToChat(null)),
    vscode.commands.registerCommand("anysola.openNewWindow", () => createPanel()),
    vscode.commands.registerCommand("anysola.addSelection", () => void addSelection()),
    vscode.commands.registerCommand("anysola.addFile", (uri: unknown, uris: unknown) => void addFiles(uri, uris)),
    vscode.commands.registerCommand("anysola.newSession", () => void sendToChat({ t: "newSession" })),
    vscode.commands.registerCommand("anysola.account", () => void sendToChat({ t: "account" })),
    vscode.commands.registerCommand("anysola.openSession", (id: unknown) => {
      if (typeof id === "string" && sessionsTree.has(id)) void sendToChat({ t: "openSession", sessionId: id })
    }),
    vscode.commands.registerCommand("anysola.renameSession", (row: unknown) => void renameSession(row)),
    vscode.commands.registerCommand("anysola.deleteSession", (row: unknown) => void deleteSession(row)),
    vscode.commands.registerCommand("anysola.exportSession", (row: unknown) => void exportSession(row)),
    vscode.commands.registerCommand("anysola.importSession", () => void importSession()),
    vscode.commands.registerCommand("anysola.deleteAllSessions", () => void deleteAllSessions()),
    vscode.commands.registerCommand("anysola.managePermissions", () => void managePermissions()),
    vscode.commands.registerCommand("anysola.openSettings", () => void vscode.commands.executeCommand("workbench.action.openSettings", "@ext:anysola.anysola-code")),
    vscode.commands.registerCommand("anysola.openConfig", () => void openDataFile("config.json", "{}\n")),
    vscode.commands.registerCommand("anysola.openInstructions", () => void openDataFile("AGENTS.md", "")),
    vscode.commands.registerCommand("anysola.mcp.add", () => void openDataFile("config.json", "{}\n")),
    vscode.commands.registerCommand("anysola.mcp.refresh", () => mcpTree.refresh()),
    vscode.commands.registerCommand("anysola.mcp.enable", (row: unknown) => void mcpTree.enable(row, true)),
    vscode.commands.registerCommand("anysola.mcp.disable", (row: unknown) => void mcpTree.enable(row, false)),
    vscode.commands.registerCommand("anysola.mcp.retry", (row: unknown) => void mcpTree.retry(row)),
    vscode.commands.registerCommand("anysola.mcp.signIn", (row: unknown) => void mcpTree.signIn(row)),
    vscode.commands.registerCommand("anysola.mcp.signOut", (row: unknown) => void mcpTree.signOut(row)),
    vscode.commands.registerCommand("anysola.restartHost", () => void restart("reconnect asked for")),
    vscode.commands.registerCommand("anysola.showLog", () => out.show(true)),
    vscode.window.registerWebviewPanelSerializer(TAB_TYPE, {
      async deserializeWebviewPanel(panel) {
        setup(panel)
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
  void vscode.commands.executeCommand("setContext", "anysola.hostState", next)
  // The views' welcome says why the start waits: only a version mismatch sets a message while "starting".
  setContext("anysola.updating", next === "starting" && !!message)
  if (next !== "ready") {
    // What the trees showed came from an agent that is gone: their welcome text says what is wrong.
    sessionsTree.clear()
    mcpTree.clear()
  }
}

/** Context keys the views' welcome texts (package.json `viewsWelcome`) switch on. */
function setContext(key: string, value: unknown): void {
  void vscode.commands.executeCommand("setContext", key, value)
}

/** A folder opened or closed in this window: the status item, the welcome texts, the trees. */
function folderChanged(): void {
  const folder = workspaceFolder()
  setContext("anysola.hasFolder", !!folder)
  if (folder) statusItem.show()
  else statusItem.hide()
  if (sessionsTree) {
    sessionsTree.refresh()
    mcpTree.refresh()
  }
}

/** Is anyone signed in: the welcome text of a signed-out window says so. Unknown (agent not running) is not "signed out". */
async function checkAuth(): Promise<void> {
  const h = host
  if (!h || state !== "ready") return
  try {
    const r = await h.invoke("auth_status", {})
    // A data fault (`fault` set) is not a sign-out: the account's data is unreadable, the user may still be signed in.
    if (host === h) {
      const signedOut = isObject(r) && r.signedIn === false && !r.fault
      setContext("anysola.signedOut", signedOut)
      // Signed out: what the last account's drafts held (images) must not come back for the next one.
      if (signedOut) draftImages.clear()
    }
  } catch {
    // The trees show their own errors; the sign-in state stays as it was.
  }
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
      // The running agent belongs to another version: other windows may use it, so it is not
      // stopped from here. It stops by itself 30 s after its last window closes or reloads.
      setState(
        "starting",
        `Anysola Code was updated. The previous version's agent (${running}) is still running; this window switches to the new one when it stops, about 30 seconds after the last window using it closes or reloads.`
      )
      if (mismatchShown) return
      mismatchShown = true
      void vscode.window.showInformationMessage(
        "Anysola Code was updated. If other VS Code windows use it, reload them to start the new version."
      )
    },
    onEvent: (event, payload) => {
      if (host !== mine) return
      broadcast({ t: "event", event, payload })
      // Two events the host adds after a command (PROTOCOL.md): the pages re-read themselves, the tree and sign-in state here.
      if (event === "sessionsChanged") return sessionsTree.refresh()
      if (event === "authChanged") return void checkAuth()
      diffs.onEvent(event, payload)
      sessionsTree.onEvent(payload)
      onCore(payload)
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
      mcpTree.refresh()
      void checkAuth()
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

function createPanel(): vscode.WebviewPanel {
  const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.Active
  // Not kept alive while hidden: the page reads its session, its asks and its draft again when shown.
  const panel = vscode.window.createWebviewPanel(TAB_TYPE, "Anysola Code", { viewColumn: column, preserveFocus: false }, { enableScripts: true, localResourceRoots: [root()] })
  setup(panel)
  return panel
}

const root = () => vscode.Uri.joinPath(context.extensionUri, "panel")

function page(holder: Holder): string {
  try {
    return webviewHtml(holder.webview, root(), workspaceFolder())
  } catch (e) {
    out.appendLine(`The window is missing from this install: ${(e as Error).message}`)
    return "<!doctype html><body>Anysola Code is missing its window files. Reinstall the extension.</body>"
  }
}

function setup(holder: Holder): void {
  holder.webview.options = { enableScripts: true, localResourceRoots: [root()] }
  if ("iconPath" in holder) holder.iconPath = vscode.Uri.joinPath(context.extensionUri, "icon.png")
  holder.webview.html = page(holder)
  surfaces.add(holder)
  // Only messages from this page's own webview reach this handler.
  holder.webview.onDidReceiveMessage((m: unknown) => {
    lastNative = holder
    void onMessage(holder, m)
  })
  if ("onDidChangeViewState" in holder) holder.onDidChangeViewState((e) => {
    if (e.webviewPanel.active) lastNative = holder
    if (!e.webviewPanel.visible) listening.delete(holder)
  })
  else holder.onDidChangeVisibility(() => {
    // A hidden view's page is destroyed: it says hello again when shown.
    if (!holder.visible) listening.delete(holder)
  })
  holder.onDidDispose(() => {
    surfaces.delete(holder)
    listening.delete(holder)
    draftImages.delete(holder)
    if (lastNative === holder) lastNative = null
  })
  startHost()
}

const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v)
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

/** Our own commands the page may ask for by name: nothing else it names runs. */
const PAGE_COMMANDS: Record<string, string> = {
  openTab: "anysola.openNewWindow",
  restart: "anysola.restartHost",
  showLog: "anysola.showLog",
  openFolder: "workbench.action.files.openFolder",
  openSettings: "anysola.openSettings",
  openConfig: "anysola.openConfig",
  openInstructions: "anysola.openInstructions",
  managePermissions: "anysola.managePermissions",
  deleteAllSessions: "anysola.deleteAllSessions",
}

async function onMessage(panel: Holder, m: unknown): Promise<void> {
  if (!isObject(m) || typeof m.t !== "string") return
  const reply = (id: number, r: { ok: unknown } | { err: unknown }) => void panel.webview.postMessage({ t: "result", id, ...r })
  switch (m.t) {
    case "hello":
      void panel.webview.postMessage({ t: "host", state, ...(stateMessage ? { message: stateMessage } : {}) })
      listening.add(panel)
      void panel.webview.postMessage(settingsMessage())
      void panel.webview.postMessage(contextMessage())
      for (const message of [...(queued.get(panel) ?? []), ...("reveal" in panel ? [] : toViewLater)]) void panel.webview.postMessage(message)
      queued.delete(panel)
      if (!("reveal" in panel)) toViewLater.length = 0
      {
        const images = draftImages.get(panel)
        if (images?.length) void panel.webview.postMessage({ t: "draftImages", images })
      }
      return
    case "cmd":
      if (typeof m.name !== "string") return
      // The one command that is about a session: the id is checked against the folder's rows, as a tree row is.
      if (m.name === "renameSession") return void (typeof m.sessionId === "string" && m.sessionId.length <= 256 ? renameSession({ id: m.sessionId }) : undefined)
      if (Object.hasOwn(PAGE_COMMANDS, m.name)) void vscode.commands.executeCommand(PAGE_COMMANDS[m.name]!)
      return
    case "draftImages": {
      const images = validDraft(m.images)
      if (!images) return
      if (images.length) draftImages.set(panel, images)
      else draftImages.delete(panel)
      return
    }
    case "pickImages": {
      if (!isId(m.id)) return
      reply(m.id, await pickImages())
      return
    }
    case "droppedUris": {
      if (!isId(m.id)) return
      reply(m.id, await droppedUris(m.uris))
      return
    }
    case "confirm": {
      // A native modal: the page cannot show a dialog of its own.
      if (!isId(m.id)) return
      const ask = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null)
      const message = ask(m.message, 300)
      const action = ask(m.action, 40)
      if (!message || !action) return reply(m.id, { err: "Bad request." })
      reply(m.id, { ok: await confirm(message, action, ask(m.detail, 600) ?? undefined) })
      return
    }
    case "openDiff": {
      if (!isId(m.id)) return
      const ask = parseDiff(m)
      reply(m.id, ask ? (await diffs.open(ask).then((e) => (e ? { err: e } : { ok: null }))) : { err: "Bad request." })
      return
    }
    case "invoke": {
      if (!isId(m.id) || typeof m.cmd !== "string" || m.cmd.length === 0 || m.cmd.length > 128) return
      if (m.args !== undefined && m.args !== null && !isObject(m.args)) return reply(m.id, { err: "Bad arguments." })
      const id = m.id
      const args = (m.args ?? {}) as Record<string, unknown>
      // Only what the page calls (allow.ts): it never opens a shell, a worktree or the host's other settings.
      const refused = refusal(m.cmd, args)
      if (refused) return reply(id, { err: refused })
      try {
        const own = await intercept(m.cmd, args)
        if (own) return reply(id, own)
        if (!host) return reply(id, { err: "Anysola Code is not running." })
        reply(id, { ok: await host.invoke(m.cmd, args) })
      } catch (e) {
        reply(id, { err: e instanceof InvokeError ? e.value : e instanceof Error ? e.message : String(e) })
      }
      return
    }
    case "opener.url": {
      if (!isId(m.id)) return
      reply(m.id, await handleHostRequest({ req: 0, kind: "opener.url", args: { url: m.url } }))
      return
    }
  }
}

/** A modal question in VS Code's own dialog: true only for the action. */
async function confirm(message: string, action: string, detail?: string): Promise<boolean> {
  return (await vscode.window.showWarningMessage(message, { modal: true, ...(detail ? { detail } : {}) }, action)) === action
}

function settingsMessage(): unknown {
  const c = vscode.workspace.getConfiguration("anysola")
  const mode = c.get<string>("defaultMode")
  return {
    t: "settings",
    defaultMode: mode === "ask" || mode === "auto" || mode === "plan" ? mode : "edits",
    defaultModel: (c.get<string>("defaultModel") ?? "").trim().slice(0, 200),
    attachEditorContext: c.get<boolean>("attachEditorContext") !== false,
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

// ---------------------------------------------------------------- the agent, as VS Code's own UI

/** Starts the host if needed and waits until it answers. */
async function ready(): Promise<Host> {
  startHost()
  const h = host
  if (!h) throw new Error("Anysola Code is not running.")
  await h.ready
  if (host !== h) throw new Error("Anysola Code restarted. Try again.")
  return h
}

const dataDir = () => path.join(homedir(), ".anysola-vscode")

/** The agent's config file (this user's, or a project's own `anysola.json` / `.anysola/`): what a save changes. */
function isAgentConfig(file: string): boolean {
  if (samePath(file, path.join(dataDir(), "config.json"))) return true
  const name = path.basename(file)
  const folder = workspaceFolder()
  return !!folder && inside(folder, file) && (name === "anysola.json" || name === "anysola.jsonc" || path.basename(path.dirname(file)) === ".anysola")
}

function configSaved(): void {
  // The agent's watcher reads the file and sends an `mcp` event; this covers a save it has not announced yet.
  mcpTree.refreshSoon()
}

/** What the agent reads, opened in the editor: made empty first when it does not exist (once the host has made its folder). */
async function openDataFile(name: "config.json" | "AGENTS.md", initial: string): Promise<void> {
  try {
    await ready()
    const file = path.join(dataDir(), name)
    if (!existsSync(file)) {
      mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
      // "wx": never over a file that appeared meanwhile.
      try {
        writeFileSync(file, initial, { flag: "wx", mode: 0o600 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
      }
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)), { preview: false })
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

function onCore(payload: unknown): void {
  if (!isObject(payload)) return
  const folder = workspaceFolder()
  const type = payload.type
  if ((type === "mcp" || type === "trust" || type === "hooks") && folder && typeof payload.directory === "string" && samePath(payload.directory, folder)) mcpTree.refreshSoon()
  // The editor shows what is on screen: only a window out of focus needs telling.
  if (type === "done" && typeof payload.sessionId === "string" && !vscode.window.state.focused && sessionsTree.knows(payload.sessionId) && vscode.workspace.getConfiguration("anysola").get<boolean>("notifyWhenDone") === true) {
    const id = payload.sessionId
    const title = sessionsTree.titleOf(id)
    void vscode.window.showInformationMessage(`Anysola Code finished${title ? `: ${title}` : "."}`, "Open").then((pick) => {
      if (pick === "Open") void sendToChat({ t: "openSession", sessionId: id })
    })
  }
  notifyWaiting(payload, folder)
}

/** Requests already announced, so one card notifies once (cleared when it is answered). */
const waitingShown = new Set<string>()

/**
 * `anysola.notifyWhenWaiting`: a session needs an answer (permission, question, form, trust card) and this window is
 * not focused. Driven by the core events the window already sees; only the window whose folder the request is in shows it.
 */
function notifyWaiting(payload: Record<string, unknown>, folder: string | null | undefined): void {
  const type = payload.type
  const key =
    type === "permission" || type === "question" ? `r:${String(payload.requestId)}` : type === "form" ? `f:${String(payload.formId)}` : undefined
  if (type === "permissionReplied" || type === "questionReplied") {
    pendingWaits.delete(`r:${String(payload.requestId)}`)
    return void waitingShown.delete(`r:${String(payload.requestId)}`)
  }
  if (type === "formReplied") {
    pendingWaits.delete(`f:${String(payload.formId)}`)
    return void waitingShown.delete(`f:${String(payload.formId)}`)
  }
  if (type === "trust") return void trustWaiting(payload, folder)
  if (!key || typeof payload.directory !== "string") return
  if (!folder || !samePath(payload.directory, folder)) return
  if (waitingShown.has(key)) return
  const what =
    type === "permission" ? "wants your permission" : type === "question" ? "has a question" : "needs a form filled in"
  const id = typeof payload.rootId === "string" ? payload.rootId : typeof payload.sessionId === "string" ? payload.sessionId : undefined
  // Kept until answered: if the window is focused now, it is announced when the window loses focus.
  pendingWaits.set(key, { message: `Anysola Code ${what}.`, sessionId: id })
  if (showWaiting(`Anysola Code ${what}.`, id)) markShown(key)
}

/** Requests not answered yet that were not announced (the window had focus): announced on losing focus. */
const pendingWaits = new Map<string, { message: string; sessionId: string | undefined }>()

function markShown(key: string): void {
  waitingShown.add(key)
  pendingWaits.delete(key)
  if (waitingShown.size > 200) waitingShown.delete(waitingShown.values().next().value as string)
}

/** On losing focus: what still waits for an answer and was not announced yet. */
function announcePending(): void {
  // Asks of an agent that stopped are gone with it.
  if (state !== "ready") return void pendingWaits.clear()
  for (const [key, w] of [...pendingWaits]) if (showWaiting(w.message, w.sessionId)) markShown(key)
}

/** A trust event also fires for an answer: only an item still undecided asks. */
function trustWaiting(payload: Record<string, unknown>, folder: string | null | undefined): void {
  if (!folder || typeof payload.directory !== "string" || !samePath(payload.directory, folder)) return
  if (!host || state !== "ready") return
  if (vscode.workspace.getConfiguration("anysola").get<boolean>("notifyWhenWaiting") === false) return
  const h = host
  void h.invoke("trust", { directory: payload.directory }).then(
    (items) => {
      if (host !== h || !Array.isArray(items)) return
      // One announcement per folder while anything is undecided there (answering one of two does not ask again).
      const undecided = items.some((i) => isObject(i) && i.decision === null)
      const key = `t:${payload.directory}`
      if (!undecided) {
        pendingWaits.delete(key)
        return void waitingShown.delete(key)
      }
      if (waitingShown.has(key)) return
      const message = "Anysola Code asks whether to trust this folder's project files."
      pendingWaits.set(key, { message, sessionId: undefined })
      if (showWaiting(message, undefined)) markShown(key)
    },
    () => {}
  )
}

/** True when it was shown (the window is not focused and the setting is on). */
function showWaiting(message: string, sessionId: string | undefined): boolean {
  if (vscode.window.state.focused) return false
  if (vscode.workspace.getConfiguration("anysola").get<boolean>("notifyWhenWaiting") === false) return false
  void vscode.window.showInformationMessage(message, "Open").then((pick) => {
    if (pick !== "Open") return
    void sendToChat(sessionId ? { t: "openSession", sessionId } : null)
  })
  return true
}

/** Tells the chat pages that sessions went away or changed: they read the list again and leave a removed one. */
function sessionsChanged(removed?: string[] | "all"): void {
  toNative({ t: "sessions", ...(removed ? { removed } : {}) })
  // The tree follows the host's own `sessionsChanged` event, which every window gets.
}

async function renameSession(arg: unknown): Promise<void> {
  let row = sessionsTree.row(arg)
  if (!row) {
    // A session made a moment ago is not in the rows yet: read them once more.
    await sessionsTree.reload()
    row = sessionsTree.row(arg)
  }
  if (!row) return void vscode.window.showWarningMessage("That session isn't in this folder's list.")
  const title = await vscode.window.showInputBox({ title: "Rename Session", value: row.title, prompt: "A new name for this session", validateInput: (v) => (v.trim() ? undefined : "A name is needed.") })
  if (title === undefined || !title.trim()) return
  try {
    await (await ready()).invoke("rename_session", { sessionId: row.id, title: title.trim() })
    sessionsChanged()
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function deleteSession(arg: unknown): Promise<void> {
  const row = sessionsTree.row(arg)
  if (!row) return
  if (!(await confirm(`Delete "${row.title || "Untitled"}"?`, "Delete", "The conversation is removed from this computer. Changes it made to your files stay."))) return
  try {
    await (await ready()).invoke("delete_session", { directory: row.directory, sessionId: row.id })
    sessionsChanged([row.id])
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function exportSession(arg: unknown): Promise<void> {
  const row = sessionsTree.row(arg)
  if (!row) return
  try {
    // The host asks where to save (requests.ts answers its dialog); null: cancelled.
    const path = await (await ready()).invoke("export_session", { directory: row.directory, sessionId: row.id })
    if (typeof path === "string") void vscode.window.showInformationMessage(`Exported to ${path}`)
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function importSession(): Promise<void> {
  const directory = workspaceFolder()
  if (!directory) return void vscode.window.showInformationMessage("Open a folder first.")
  try {
    const row = await (await ready()).invoke("import_session", { directory })
    if (!isObject(row) || typeof row.id !== "string") return
    sessionsTree.refresh()
    sessionsChanged()
    await sendToChat({ t: "openSession", sessionId: row.id })
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function deleteAllSessions(): Promise<void> {
  if (!(await confirm("Delete all sessions?", "Delete All", "Every session of every folder is removed from this computer, not only this folder's. Sessions with a turn running are kept. Changes made to your files stay."))) return
  try {
    const r = await (await ready()).invoke("delete_all_sessions", {})
    const o = isObject(r) ? r : {}
    sessionsChanged("all")
    const kept = typeof o.kept === "number" ? o.kept : 0
    void vscode.window.showInformationMessage(`Deleted ${typeof o.deleted === "number" ? o.deleted : 0} sessions${kept ? `; ${kept} kept (a turn is running or being applied)` : ""}.`)
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** The answers "Always allow" saved for this folder's project: pick the ones to forget. */
async function managePermissions(): Promise<void> {
  const folder = workspaceFolder()
  if (!folder) return void vscode.window.showInformationMessage("Open a folder first.")
  try {
    const h = await ready()
    const r = await h.invoke("permissions", { directory: folder })
    const all = isObject(r) && Array.isArray(r.saved) ? r.saved : []
    const mine = all.filter(
      (p): p is { projectId: string; folder: string; action: string; resource: string } =>
        isObject(p) && typeof p.projectId === "string" && typeof p.folder === "string" && typeof p.action === "string" && typeof p.resource === "string" && inside(p.folder, folder)
    )
    if (mine.length === 0) return void vscode.window.showInformationMessage("No saved permissions for this folder. \"Always allow\" on a request saves one here.")
    type Item = vscode.QuickPickItem & { entry?: (typeof mine)[number]; all?: true }
    const items: Item[] = [
      { label: "$(trash) Forget all", description: `${mine.length} saved`, all: true },
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      ...mine.map((p): Item => ({ label: p.resource, description: p.action, entry: p })),
    ]
    const picked = await vscode.window.showQuickPick(items, { canPickMany: true, title: "Saved permissions", placeHolder: "Select the ones to forget; the agent will ask again" })
    if (!picked || picked.length === 0) return
    if (picked.some((i) => i.all)) {
      if (!(await confirm("Forget all saved permissions of this folder?", "Forget All", `${mine.length} saved answers go; the agent asks again for each.`))) return
      for (const projectId of new Set(mine.map((p) => p.projectId))) await h.invoke("permission_forget_all", { projectId })
      return void vscode.window.showInformationMessage("Forgot all saved permissions.")
    }
    for (const i of picked) if (i.entry) await h.invoke("permission_forget", { projectId: i.entry.projectId, action: i.entry.action, resource: i.entry.resource })
    void vscode.window.showInformationMessage(`Forgot ${picked.length} saved permission${picked.length === 1 ? "" : "s"}.`)
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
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
  if (unquotable(now.file)) return void vscode.window.showWarningMessage(`Not added, the name has a quote: ${path.basename(now.file)}.`)
  const mention = `${mentionOf(now.file)}${sel ? ` (lines ${sel.start}${sel.end > sel.start ? `-${sel.end}` : ""})` : ""} `
  await sendToChat({ t: "mention", text: mention })
}

/**
 * Brings the chat up (the page the user used last, else the side bar view), hands it a message (none: only
 * focus) and tells it to put the cursor in its message box (`{t:"focus"}`). A page that is hidden is not
 * loaded (its message would be lost): the message waits for that page and goes with its hello.
 */
async function sendToChat(message: unknown): Promise<void> {
  const messages = message === null ? [FOCUS] : [message, FOCUS]
  const target = lastNative && listening.has(lastNative) ? lastNative : [...listening][0]
  if (target?.visible) {
    if ("reveal" in target) target.reveal(undefined, false)
    else await vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
    for (const m of messages) void target.webview.postMessage(m)
    return
  }
  // No page is showing (or one is just going): the message waits for the one that will show.
  const later = target ? (queued.get(target) ?? queued.set(target, []).get(target)!) : toViewLater
  for (const m of messages) if (m !== FOCUS || later[later.length - 1] !== FOCUS) later.push(m)
  if (target && "reveal" in target) target.reveal(undefined, false)
  else await vscode.commands.executeCommand(`${CHAT_VIEW}.focus`)
}

const FOCUS = { t: "focus" }

// ---------------------------------------------------------------- images and files handed to the chat

/** VS Code's file dialog for images; the page never names a path. Refused files are said in a warning, the good ones still go. */
async function pickImages(): Promise<{ ok: Attachment[] } | { err: string }> {
  try {
    const picked = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFolders: false, filters: { Images: ["png", "jpg", "jpeg", "gif", "webp"] }, openLabel: "Attach" })
    if (!picked || picked.length === 0) return { ok: [] }
    const images: Attachment[] = []
    const refused: string[] = []
    for (const uri of picked) {
      const name = plainName(uri.path)
      if (images.length >= IMAGE_MAX_COUNT) {
        refused.push(`${name} (at most ${IMAGE_MAX_COUNT} images)`)
        continue
      }
      try {
        const stat = await vscode.workspace.fs.stat(uri)
        if (stat.size > IMAGE_MAX_BYTES) {
          refused.push(`${name} (over 5 MB)`)
          continue
        }
        const bytes = await vscode.workspace.fs.readFile(uri)
        const mime = bytes.length > IMAGE_MAX_BYTES ? null : sniffImage(bytes)
        if (!mime) {
          refused.push(`${name} (not a PNG, JPEG, GIF or WebP image)`)
          continue
        }
        images.push({ mime, data: Buffer.from(bytes).toString("base64"), name })
      } catch {
        refused.push(`${name} (could not be read)`)
      }
    }
    if (refused.length) void vscode.window.showWarningMessage(`Not attached: ${refused.slice(0, 5).join(", ")}${refused.length > 5 ? `, and ${refused.length - 5} more` : ""}.`)
    return { ok: images }
  } catch (e) {
    return { err: e instanceof Error ? e.message : String(e) }
  }
}

/** Mentions for files and folders: what Alt+K and `describe` mention for the editor, with the same policy. */
async function mentionsOf(uris: vscode.Uri[]): Promise<string | null> {
  const folderUri = vscode.workspace.workspaceFolders?.find((f) => f.uri.scheme === "file")?.uri
  const folder = workspaceFolder()
  const list: Mention[] = []
  const skipped: string[] = []
  let realFolder: string | null = null
  if (folder) realFolder = await realpath(folder).catch(() => folder)
  for (const uri of uris) {
    // Only this window's own kind of location: a `vscode-remote:` or `untitled:` URI has no path the agent can read.
    if (uri.scheme !== (folderUri?.scheme ?? "file") || uri.authority !== (folderUri?.authority ?? "")) continue
    if (oddPath(uri.path, process.platform === "win32") || (uri.scheme !== "file" && hasDotDot(uri.path))) continue
    let dir = false
    try {
      dir = ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0
    } catch {
      continue
    }
    // Links and `..` resolved: a link in the folder that points out is outside.
    const real = uri.scheme === "file" ? await realpath(uri.fsPath).catch(() => null) : uri.fsPath
    if (real === null) continue
    if (unquotable(uri.fsPath) || unquotable(real)) {
      skipped.push(path.basename(uri.fsPath))
      continue
    }
    list.push(mentionFor(folder, uri.fsPath, dir, { path: real, folder: realFolder }))
  }
  if (skipped.length) void vscode.window.showWarningMessage(`Not added, the name has a quote: ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? `, and ${skipped.length - 5} more` : ""}.`)
  // A file outside the folder or a key / credentials file is not mentioned silently.
  const risky = list.filter((m) => m.risk)
  let kept = list
  if (risky.length) {
    const outside = risky.filter((m) => m.risk === "outside").length
    const what = outside && outside < risky.length ? "outside this folder or may hold secrets" : outside ? "outside this folder" : "may hold secrets"
    const names = risky.slice(0, 5).map((m) => m.label).join(", ") + (risky.length > 5 ? `, and ${risky.length - 5} more` : "")
    const yes = await confirm(`Add ${risky.length === 1 ? "a file that is" : `${risky.length} files that are`} ${what}?`, "Add", `${names}\n\nThe agent will be able to read ${risky.length === 1 ? "it" : "them"}.`)
    if (!yes) kept = list.filter((m) => !m.risk)
  }
  return joinMentions(kept)
}

async function droppedUris(v: unknown): Promise<{ ok: string | null } | { err: string }> {
  if (!Array.isArray(v) || v.length > 50) return { err: "Bad request." }
  const uris: vscode.Uri[] = []
  for (const s of v) {
    if (typeof s !== "string" || s.length === 0 || s.length > 4096) continue
    try {
      uris.push(vscode.Uri.parse(s, true))
    } catch {
      // Not a URI: ignored.
    }
  }
  try {
    return { ok: await mentionsOf(uris) }
  } catch (e) {
    return { err: e instanceof Error ? e.message : String(e) }
  }
}

/** "Add to Chat" on Explorer rows and editor tabs: VS Code passes `(uri, uris[])`; none: the file in the editor. */
async function addFiles(uri: unknown, uris: unknown): Promise<void> {
  const list = (Array.isArray(uris) ? uris : [uri]).filter((u): u is vscode.Uri => u instanceof vscode.Uri).slice(0, 50)
  if (list.length === 0 && !(uri instanceof vscode.Uri) && lastEditor) list.push(vscode.Uri.file(lastEditor.abs))
  if (list.length === 0) return void vscode.window.showInformationMessage("Open a file or pick one in the Explorer first.")
  try {
    const text = await mentionsOf(list)
    if (text) await sendToChat({ t: "mention", text: text + " " })
  } catch (e) {
    void vscode.window.showErrorMessage(`Anysola Code: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// ---------------------------------------------------------------- the sessions of this folder

type Row = { id: string; title: string; updated: number; directory: string }

class SessionsTree implements vscode.TreeDataProvider<Row>, vscode.Disposable {
  private rows: Row[] = []
  /** Sessions of this folder this window has heard of (a new one is not in the list yet): id to title. */
  private readonly known = new Map<string, string>()
  private asked = false
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.emitter.event
  private timer: ReturnType<typeof setTimeout> | undefined

  has(id: string): boolean {
    return this.rows.some((r) => r.id === id)
  }

  row(arg: unknown): Row | undefined {
    const id = isObject(arg) ? arg.id : undefined
    return typeof id === "string" ? this.rows.find((r) => r.id === id) : undefined
  }

  clear(): void {
    this.rows = []
    sessionsView.message = undefined
    this.emitter.fire()
  }

  titleOf(id: string): string | undefined {
    return this.rows.find((r) => r.id === id)?.title || this.known.get(id)
  }

  knows(id: string): boolean {
    return this.has(id) || this.known.has(id)
  }

  getTreeItem(r: Row): vscode.TreeItem {
    const item = new vscode.TreeItem(r.title || "Untitled", vscode.TreeItemCollapsibleState.None)
    item.id = r.id
    item.description = ago(r.updated)
    item.iconPath = new vscode.ThemeIcon("comment")
    item.contextValue = "session"
    item.tooltip = `${r.title || "Untitled"}\n${new Date(r.updated).toLocaleString()}`
    item.command = { command: "anysola.openSession", title: "Open Session", arguments: [r.id] }
    return item
  }

  getChildren(): Row[] {
    if (!this.asked) {
      // The first time the view is shown: the agent starts now, not at startup.
      this.asked = true
      startHost()
      if (host?.alive) this.refresh()
    }
    return this.rows
  }

  onEvent(payload: unknown): void {
    const type = isObject(payload) ? payload.type : undefined
    const folder = workspaceFolder()
    if (isObject(payload) && typeof payload.sessionId === "string") {
      if (type === "created" && folder && typeof payload.directory === "string" && samePath(payload.directory, folder)) this.known.set(payload.sessionId, typeof payload.title === "string" ? payload.title : "")
      else if (type === "title" && typeof payload.title === "string" && this.known.has(payload.sessionId)) this.known.set(payload.sessionId, payload.title)
    }
    if (["created", "title", "done", "failed", "settled", "interrupted"].includes(type as string)) this.refreshSoon()
  }

  private refreshSoon(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.refresh(), 600)
  }

  refresh(): void {
    void this.reload()
  }

  /** Reads the list again; resolves when the rows are updated (or the read failed: said in the view). */
  reload(): Promise<void> {
    const folder = workspaceFolder()
    if (!host || !folder) return Promise.resolve()
    const same = (a: string) => samePath(a, folder)
    return host.invoke("sessions", {}).then(
      (all) => {
        if (!Array.isArray(all)) return
        this.rows = all
          .filter((r): r is Record<string, unknown> => isObject(r) && typeof r.id === "string" && typeof r.directory === "string" && same(r.directory))
          .map((r) => ({ id: r.id as string, title: typeof r.title === "string" ? r.title : "", updated: typeof r.updated === "number" ? r.updated : 0, directory: r.directory as string }))
          .sort((a, b) => b.updated - a.updated)
        for (const r of this.rows) this.known.set(r.id, r.title)
        sessionsView.message = undefined
        this.emitter.fire()
      },
      (e) => {
        // Said in the view, not swallowed: an empty list would read as "no sessions".
        sessionsView.message = `Could not read the sessions: ${e instanceof InvokeError ? String(e.value) : e instanceof Error ? e.message : String(e)}`
      }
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
