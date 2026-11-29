import { existsSync } from "node:fs"
import { homedir } from "node:os"
import * as path from "node:path"

import * as vscode from "vscode"

import { Host, InvokeError, RestartGate, type HostAnswer, type HostRequest } from "./host.ts"
import { handleHostRequest, intercept } from "./requests.ts"
import { webviewHtml } from "./html.ts"

const VIEW_TYPE = "anysola.chat"
type State = "starting" | "ready" | "crashed"

let out: vscode.OutputChannel
let host: Host | null = null
let state: State = "starting"
let stateMessage: string | undefined
let context: vscode.ExtensionContext
const panels = new Set<vscode.WebviewPanel>()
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

  // None of these takes an argument: another extension can run any registered command, so none
  // may carry an invoke or a prompt in.
  ctx.subscriptions.push(
    vscode.commands.registerCommand("anysola.open", () => {
      const existing = [...panels][0]
      if (existing) existing.reveal(existing.viewColumn ?? vscode.ViewColumn.Active)
      else createPanel()
    }),
    vscode.commands.registerCommand("anysola.openNewWindow", () => createPanel()),
    vscode.commands.registerCommand("anysola.restartHost", () => void restart("reconnect asked for")),
    // The window opens its own palette on Ctrl+K; VS Code would also start a Ctrl+K chord and swallow the next key.
    vscode.commands.registerCommand("anysola.swallowKey", () => {}),
    vscode.commands.registerCommand("anysola.showLog", () => out.show(true)),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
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
  for (const p of panels) void p.webview.postMessage(message)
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
      if (host === mine) broadcast({ t: "event", event, payload })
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
  const panel = vscode.window.createWebviewPanel(
    VIEW_TYPE,
    "Anysola Code",
    { viewColumn: column, preserveFocus: false },
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [webviewRoot()] }
  )
  setup(panel)
  return panel
}

function webviewRoot(): vscode.Uri {
  return vscode.Uri.joinPath(context.extensionUri, "webview")
}

function setup(panel: vscode.WebviewPanel): void {
  panel.webview.options = { enableScripts: true, localResourceRoots: [webviewRoot()] }
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, "icon.png")
  try {
    panel.webview.html = webviewHtml(panel.webview, webviewRoot(), workspaceFolder())
  } catch (e) {
    out.appendLine(`The window is missing from this install: ${(e as Error).message}`)
    panel.webview.html = "<!doctype html><body>Anysola Code is missing its window files. Reinstall the extension.</body>"
  }
  panels.add(panel)
  // Only messages from this panel's own webview reach this handler.
  panel.webview.onDidReceiveMessage((m: unknown) => void onMessage(panel, m))
  panel.onDidDispose(() => {
    panels.delete(panel)
    void closeTerminals(panel)
  })
  startHost()
}

/**
 * The host is shared by every VS Code window, but each panel's embedded terminals are its own: the
 * window closes "all" terminals when it loads, which must not end another panel's.
 */
const panelTerminals = new WeakMap<vscode.WebviewPanel, Set<string>>()

function terminalsOf(panel: vscode.WebviewPanel): Set<string> {
  let ids = panelTerminals.get(panel)
  if (!ids) panelTerminals.set(panel, (ids = new Set()))
  return ids
}

async function closeTerminals(panel: vscode.WebviewPanel): Promise<void> {
  const ids = [...terminalsOf(panel)]
  terminalsOf(panel).clear()
  await Promise.all(ids.map((id) => host?.invoke("terminal_close", { id }).catch(() => undefined)))
}

/** Terminal calls kept to the panel's own terminals; `undefined`: forward as is. */
async function terminalScope(
  panel: vscode.WebviewPanel,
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

async function onMessage(panel: vscode.WebviewPanel, m: unknown): Promise<void> {
  if (!isObject(m) || typeof m.t !== "string") return
  const reply = (id: number, r: { ok: unknown } | { err: unknown }) => void panel.webview.postMessage({ t: "result", id, ...r })
  switch (m.t) {
    case "reload":
      // A new nonce makes the html differ, so VS Code rebuilds the page (the window reloads after a host restart).
      try {
        panel.webview.html = webviewHtml(panel.webview, webviewRoot(), workspaceFolder())
      } catch (e) {
        out.appendLine(`The window is missing from this install: ${(e as Error).message}`)
      }
      return
    case "hello":
      void panel.webview.postMessage({ t: "host", state, ...(stateMessage ? { message: stateMessage } : {}) })
      return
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
          if (panels.has(panel)) terminalsOf(panel).add(ok.id)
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
