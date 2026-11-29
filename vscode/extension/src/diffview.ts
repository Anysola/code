// VS Code's native diff for an edit the agent asks permission for: the file as it is against the file as
// it would be, with Accept / Reject buttons in the editor title that answer the same request as the chat
// panel's card. The proposed text is the request's hunks applied to the file on disk (patch.ts).
import * as path from "node:path"

import * as vscode from "vscode"

import { proposedText, type PatchFile } from "./patch.ts"

export const SCHEME = "anysola-proposed"
const MAX_PATCH = 4 * 1024 * 1024
export const MAX_FILES = 4

export type DiffAsk = {
  requestId: string
  sessionId: string
  rootId: string | null
  directory: string
  files: PatchFile[]
}

type Entry = { requestId: string; sessionId: string; rootId: string | null; directory: string; uris: Set<string>; shown: boolean }

export type Replier = (directory: string, requestId: string, reply: "once" | "reject") => Promise<unknown>

export class DiffView {
  private readonly texts = new Map<string, string>()
  private readonly byRequest = new Map<string, Entry>()
  private readonly changed = new vscode.EventEmitter<vscode.Uri>()

  private readonly answer: Replier
  private replying = false

  constructor(answer: Replier) {
    this.answer = answer
  }

  register(ctx: vscode.ExtensionContext): void {
    const sync = () => void vscode.commands.executeCommand("setContext", "anysola.diffActive", this.active() !== undefined)
    ctx.subscriptions.push(
      this.changed,
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
        onDidChange: this.changed.event,
        provideTextDocumentContent: (uri) => this.texts.get(uri.toString()) ?? "",
      }),
      vscode.window.tabGroups.onDidChangeTabs(() => {
        sync()
        this.forgetClosed()
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(sync),
      // No argument is read: they act on the diff that is open, which only this module made.
      vscode.commands.registerCommand("anysola.diffAccept", () => void this.decide("once")),
      vscode.commands.registerCommand("anysola.diffReject", () => void this.decide("reject"))
    )
    sync()
  }

  /** Opens one diff per file of the request (the first few). Resolves to an error text, or null. */
  async open(ask: DiffAsk): Promise<string | null> {
    if (ask.files.length > MAX_FILES) return "That change touches too many files to compare here."
    if (ask.files.reduce((n, f) => n + f.patch.length, 0) > MAX_PATCH) return "That change is too large to compare here."
    // A second Compare of the same request starts from nothing: dropping later would delete what this one sets.
    this.drop(ask.requestId)
    const entry: Entry = { requestId: ask.requestId, sessionId: ask.sessionId, rootId: ask.rootId, directory: ask.directory, uris: new Set(), shown: false }
    const opened: { left: vscode.Uri; right: vscode.Uri; title: string }[] = []
    for (const file of ask.files) {
      const abs = path.resolve(ask.directory, file.file)
      const target = vscode.Uri.file(abs)
      // Only this window's own folders: the request names the file, and the page that sent it is not trusted with the rest.
      if (!vscode.workspace.getWorkspaceFolder(target)) return "That file is outside this workspace."
      // The left side is the editor's buffer: unsaved edits would make it differ from the disk the patch was made for.
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === target.toString())
      if (doc?.isDirty) return "Save the file first, so the comparison matches what the agent sees."
      const current = await read(target)
      const proposed = proposedText(current, file)
      if (proposed === null) return "The file changed since this was asked, so it can't be compared."
      const stamp = `${encodeURIComponent(ask.requestId)}/${opened.length}`
      const right = vscode.Uri.from({ scheme: SCHEME, path: `/${stamp}/new/${file.file}` })
      this.texts.set(right.toString(), proposed)
      entry.uris.add(right.toString())
      let left = target
      if (current === null) {
        left = vscode.Uri.from({ scheme: SCHEME, path: `/${stamp}/old/${file.file}` })
        this.texts.set(left.toString(), "")
      }
      opened.push({ left, right, title: `${path.basename(file.file)} ↔ Anysola Code` })
    }
    if (opened.length === 0) return "Nothing to compare."
    this.byRequest.set(ask.requestId, entry)
    for (const o of opened) await vscode.commands.executeCommand("vscode.diff", o.left, o.right, o.title, { preview: false })
    entry.shown = true
    return null
  }

  /** Core events: a request answered (here or in the panel), or its turn over, closes its diffs. */
  onEvent(event: string, payload: unknown): void {
    if (event !== "core" || !payload || typeof payload !== "object") return
    const p = payload as { type?: unknown; requestId?: unknown; sessionId?: unknown }
    if (p.type === "permissionReplied" && typeof p.requestId === "string") void this.close(p.requestId)
    else if (["done", "failed", "interrupted", "settled"].includes(p.type as string) && typeof p.sessionId === "string") {
      for (const e of [...this.byRequest.values()]) if (e.sessionId === p.sessionId || e.rootId === p.sessionId) void this.close(e.requestId)
    }
  }

  /** The request whose diff is the active editor, if it is one of ours. */
  private active(): Entry | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input
    if (!(input instanceof vscode.TabInputTextDiff) || input.modified.scheme !== SCHEME) return undefined
    const key = input.modified.toString()
    for (const e of this.byRequest.values()) if (e.uris.has(key)) return e
    return undefined
  }

  private async decide(reply: "once" | "reject"): Promise<void> {
    const e = this.active()
    // A second click while the answer is on its way would answer twice.
    if (!e || this.replying) return
    this.replying = true
    try {
      await this.answer(e.directory, e.requestId, reply)
    } catch (err) {
      // The diff stays open: the request is still waiting.
      void vscode.window.showWarningMessage(`Anysola Code: ${err instanceof Error ? err.message : String(err)}`)
      return
    } finally {
      this.replying = false
    }
    await this.close(e.requestId)
  }

  /** A diff closed by hand ends its entry, so the request has no Accept/Reject left to answer. */
  private forgetClosed(): void {
    const open = new Set(
      vscode.window.tabGroups.all.flatMap((g) => g.tabs).flatMap((t) => (t.input instanceof vscode.TabInputTextDiff ? [t.input.modified.toString()] : []))
    )
    for (const e of [...this.byRequest.values()]) if (e.shown && ![...e.uris].some((u) => open.has(u))) this.drop(e.requestId)
  }

  private drop(requestId: string): void {
    const e = this.byRequest.get(requestId)
    if (!e) return
    for (const u of e.uris) this.texts.delete(u)
    this.byRequest.delete(requestId)
  }

  private async close(requestId: string): Promise<void> {
    const e = this.byRequest.get(requestId)
    if (!e) return
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputTextDiff && e.uris.has(t.input.modified.toString()))
    this.drop(requestId)
    if (tabs.length) await vscode.window.tabGroups.close(tabs)
    void vscode.commands.executeCommand("setContext", "anysola.diffActive", this.active() !== undefined)
  }
}

/** The file's text on disk (what the agent reads), without a byte-order mark; null when it is not there. */
async function read(uri: vscode.Uri): Promise<string | null> {
  try {
    const bytes = await vscode.workspace.fs.readFile(uri)
    const text = new TextDecoder("utf-8").decode(bytes)
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  } catch {
    return null
  }
}
