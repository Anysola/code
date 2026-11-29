import * as vscode from "vscode"

import { handleHostRequest } from "./requests.ts"

/** What the tree needs of the extension: the shared host and the window's folder. Nothing starts until a view is shown. */
export interface Api {
  invoke(cmd: string, args: Record<string, unknown>): Promise<unknown>
  folder(): string | null
  /** Starts the host if it is not running (the first real use). */
  ensure(): void
  confirm(message: string, action: string, detail?: string): Promise<boolean>
  /** Shows (or, with undefined, clears) a line above the rows: why the list could not be read. */
  report(message: string | undefined): void
}

type Status = "connected" | "pending" | "disabled" | "failed" | "needs_auth" | "waiting"
export type Server = {
  name: string
  kind: "remote" | "local"
  target: string
  status: Status
  error: string | null
  oauth: boolean
  signedIn: boolean
  tools: number | null
  replaces: boolean
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const STATUSES = new Set(["connected", "pending", "disabled", "failed", "needs_auth", "waiting"])

export function parseServers(list: unknown): Server[] {
  if (!Array.isArray(list)) return []
  const out: Server[] = []
  for (const s of list) {
    if (!isObject(s) || typeof s.name !== "string" || typeof s.status !== "string" || !STATUSES.has(s.status)) continue
    out.push({
      name: s.name,
      kind: s.kind === "remote" ? "remote" : "local",
      target: typeof s.target === "string" ? s.target : "",
      status: s.status as Status,
      error: typeof s.error === "string" ? s.error : null,
      oauth: s.oauth === true,
      signedIn: s.signedIn === true,
      tools: typeof s.tools === "number" ? s.tools : null,
      replaces: s.replaces === true,
    })
  }
  return out
}

const WORDS: Record<Status, string> = {
  connected: "connected",
  pending: "starting",
  disabled: "disabled",
  failed: "failed",
  needs_auth: "needs sign-in",
  waiting: "waiting for approval",
}

/** The icon of a server's state: a check, a cross, a key, a slash, a spinner, a shield. */
export function iconOf(s: Server): vscode.ThemeIcon {
  switch (s.status) {
    case "connected":
      return new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
    case "failed":
      return new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
    case "needs_auth":
      return new vscode.ThemeIcon("key", new vscode.ThemeColor("list.warningForeground"))
    case "disabled":
      return new vscode.ThemeIcon("circle-slash", new vscode.ThemeColor("disabledForeground"))
    case "pending":
      return new vscode.ThemeIcon("loading~spin")
    case "waiting":
      return new vscode.ThemeIcon("shield", new vscode.ThemeColor("list.warningForeground"))
  }
}

/** The "MCP Servers" view: the folder's servers with their state, and the actions a server has. */
export class McpTree implements vscode.TreeDataProvider<Server>, vscode.Disposable {
  private rows: Server[] = []
  private asked = false
  private readonly emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.emitter.event
  private timer: ReturnType<typeof setTimeout> | undefined

  private readonly api: Api

  constructor(api: Api) {
    this.api = api
  }

  /** The argument of a command is only ever one of our own rows. */
  find(arg: unknown): Server | undefined {
    const name = isObject(arg) ? arg.name : undefined
    return typeof name === "string" ? this.rows.find((r) => r.name === name) : undefined
  }

  getTreeItem(s: Server): vscode.TreeItem {
    const item = new vscode.TreeItem(s.name, vscode.TreeItemCollapsibleState.None)
    item.id = s.name
    item.description = s.status === "connected" && s.tools !== null ? `${s.tools} tool${s.tools === 1 ? "" : "s"}` : WORDS[s.status]
    item.iconPath = iconOf(s)
    item.contextValue = `mcp:${s.status}:${s.oauth ? (s.signedIn ? "oauth-in" : "oauth-out") : "plain"}`
    // Plain text: a server's own words (an error) never render as markup.
    item.tooltip = [`${s.name} (${s.kind}, ${WORDS[s.status]})`, s.target, s.error ?? "", s.replaces ? "Allowing it replaces your server of this name." : ""].filter(Boolean).join("\n")
    return item
  }

  getChildren(): Server[] {
    if (!this.asked) {
      this.asked = true
      this.api.ensure()
      this.refresh()
    }
    return this.rows
  }

  clear(): void {
    this.rows = []
    this.api.report(undefined)
    this.emitter.fire()
  }

  refreshSoon(): void {
    if (!this.asked) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.refresh(), 400)
  }

  refresh(): void {
    const directory = this.api.folder()
    if (!directory) return
    this.api.invoke("mcp_list", { directory }).then(
      (list) => {
        this.api.report(undefined)
        this.set(list)
      },
      (e) => this.api.report(`Could not read the MCP servers: ${e instanceof Error ? e.message : isObject(e) && "value" in e ? String(e.value) : String(e)}`)
    )
  }

  private set(list: unknown): void {
    this.rows = parseServers(list)
    this.emitter.fire()
  }

  private async call(name: string, cmd: string, args: Record<string, unknown> = {}): Promise<void> {
    const directory = this.api.folder()
    if (!directory) return
    try {
      this.set(await this.api.invoke(cmd, { directory, name, ...args }))
    } catch (e) {
      void vscode.window.showErrorMessage(`${name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  enable(arg: unknown, enabled: boolean): Promise<void> {
    const s = this.find(arg)
    return s ? this.call(s.name, "mcp_enable", { enabled }) : Promise.resolve()
  }

  retry(arg: unknown): Promise<void> {
    const s = this.find(arg)
    return s ? this.call(s.name, "mcp_retry") : Promise.resolve()
  }

  async signOut(arg: unknown): Promise<void> {
    const s = this.find(arg)
    if (!s || !(await this.api.confirm(`Sign out of ${s.name}?`, "Sign Out", "The server keeps its place in your config; you can sign in again."))) return
    await this.call(s.name, "mcp_sign_out")
  }

  async signIn(arg: unknown): Promise<void> {
    const s = this.find(arg)
    const directory = this.api.folder()
    if (!s || !directory) return
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Signing in to ${s.name}: finish in your browser`, cancellable: true },
      async (_progress, cancel) => {
        let cancelled = false
        cancel.onCancellationRequested(() => {
          cancelled = true
          void this.api.invoke("mcp_sign_in_cancel", { directory, name: s.name }).catch(() => undefined)
        })
        try {
          const start = await this.api.invoke("mcp_sign_in", { directory, name: s.name })
          const url = isObject(start) && typeof start.url === "string" ? start.url : null
          if (url) await handleHostRequest({ req: 0, kind: "opener.url", args: { url } })
          this.set(await this.api.invoke("mcp_sign_in_wait", { directory, name: s.name }))
        } catch (e) {
          if (!cancelled) void vscode.window.showErrorMessage(`${s.name}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    )
  }

  dispose(): void {
    clearTimeout(this.timer)
    this.emitter.dispose()
  }
}
