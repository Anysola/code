import * as path from "node:path"
import { realpathSync, statSync } from "node:fs"

import * as vscode from "vscode"

import { answerDiagnostics, type Facade } from "./diagnostics.ts"
import { samePath } from "./paths.ts"
import type { HostAnswer, HostRequest } from "./host.ts"

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined)

const ok = (value: unknown = null): HostAnswer => ({ ok: value })
const err = (message: string): HostAnswer => ({ err: message })

function filters(v: unknown): Record<string, string[]> | undefined {
  if (!Array.isArray(v)) return undefined
  const out: Record<string, string[]> = {}
  for (const f of v) {
    if (!isObject(f) || typeof f.name !== "string" || !Array.isArray(f.extensions)) continue
    out[f.name] = f.extensions.filter((e): e is string => typeof e === "string")
  }
  return Object.keys(out).length ? out : undefined
}

/** What Rust asks of VS Code: dialogs, links, notifications. */
export async function handleHostRequest(r: HostRequest): Promise<HostAnswer> {
  const a = isObject(r.args) ? r.args : {}
  try {
    switch (r.kind) {
      case "dialog.open": {
        const directory = a.directory === true
        const multiple = a.multiple === true
        const picked = await vscode.window.showOpenDialog({
          canSelectFolders: directory,
          canSelectFiles: !directory,
          canSelectMany: multiple,
          title: text(a.title),
          defaultUri: text(a.defaultPath) ? vscode.Uri.file(a.defaultPath as string) : undefined,
          filters: filters(a.filters),
        })
        if (!picked || picked.length === 0) return ok(null)
        return ok(multiple ? picked.map((u) => u.fsPath) : picked[0]!.fsPath)
      }
      case "dialog.save": {
        const picked = await vscode.window.showSaveDialog({
          title: text(a.title),
          defaultUri: text(a.defaultPath) ? vscode.Uri.file(a.defaultPath as string) : undefined,
          filters: filters(a.filters),
        })
        return ok(picked ? picked.fsPath : null)
      }
      case "opener.url": {
        const raw = text(a.url)
        if (!raw) return err("No link.")
        let url: URL
        try {
          url = new URL(raw)
        } catch {
          return err("That is not a link.")
        }
        // Anything else (file:, command:, vscode:) would run something on this computer.
        if (!["http:", "https:", "mailto:"].includes(url.protocol)) return err(`Links of kind ${url.protocol} are not opened.`)
        await vscode.env.openExternal(vscode.Uri.parse(url.href, true))
        return ok(null)
      }
      case "opener.path": {
        const p = text(a.path)
        if (!p || !path.isAbsolute(p)) return err("That path is not absolute.")
        const uri = vscode.Uri.file(p)
        if (a.reveal === true) await vscode.commands.executeCommand("revealFileInOS", uri)
        else if (isDirectory(p)) await vscode.commands.executeCommand("revealFileInOS", uri)
        else await vscode.commands.executeCommand("vscode.open", uri)
        return ok(null)
      }
      case "diagnostics":
        // What VS Code shows as Problems for a file the agent wrote; null = cannot say (PROTOCOL.md).
        return ok((await answerDiagnostics(a, editorFacade())).ok)
      case "notify":
        // The agent's own notifications (a finished turn, an approval asked) are not shown: the extension tells about
        // a finished session once, from its own `done` handling, which obeys `anysola.notifyWhenDone`.
        return ok(null)
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
  return err(`unknown request: ${r.kind}`)
}

/** VS Code's side of the `diagnostics` logic: this window's local folders, documents and Problems. Shows nothing. */
function editorFacade(): Facade {
  return {
    windows: process.platform === "win32",
    folders: () => (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath),
    realpath: (p) => {
      try {
        return realpathSync.native(p)
      } catch {
        return undefined
      }
    },
    loaded: () =>
      vscode.workspace.textDocuments
        .filter((d) => d.uri.scheme === "file")
        .map((d) => ({
          uri: d.uri,
          fsPath: d.uri.fsPath,
          get isDirty() {
            return d.isDirty
          },
          get isClosed() {
            return d.isClosed
          },
          languageId: d.languageId,
          getText: () => d.getText(),
        })),
    onTextChange: (listener) => vscode.workspace.onDidChangeTextDocument((e) => listener(e.document.uri.fsPath)),
    onDiagnostics: (listener) =>
      vscode.languages.onDidChangeDiagnostics((e) => listener(e.uris.filter((u) => u.scheme === "file").map((u) => u.fsPath))),
    inTab: (p) => {
      const same = (uri: vscode.Uri) => uri.scheme === "file" && samePath(uri.fsPath, p)
      return vscode.window.tabGroups.all.some((g) =>
        g.tabs.some(
          (t) =>
            (t.input instanceof vscode.TabInputText && same(t.input.uri)) ||
            (t.input instanceof vscode.TabInputTextDiff && same(t.input.modified)),
        ),
      )
    },
    diagnostics: (doc) =>
      vscode.languages.getDiagnostics(doc.uri as vscode.Uri).map((d) => ({
        severity: d.severity,
        line: d.range.start.line,
        character: d.range.start.character,
        message: d.message,
        source: d.source,
      })),
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * Commands the window sends that VS Code answers itself (PROTOCOL.md). `undefined`: not ours,
 * forward it to the host. Updates come from the Marketplace, and the editor owns closing.
 */
export async function intercept(cmd: string, args: Record<string, unknown>): Promise<HostAnswer | undefined> {
  switch (cmd) {
    case "editors":
      // The shape editor.rs returns: `[{id, name}]`, the preferred one first.
      return ok([{ id: "vscode", name: vscode.env.appName }])
    case "open_in_editor":
      return openInEditor(args)
    case "update_check":
      return ok({ available: false })
    case "update_install":
      return err("Updates come from the Extensions view.")
    case "quit":
    case "keep_open":
      return ok(null)
  }
  return undefined
}

async function openInEditor(a: Record<string, unknown>): Promise<HostAnswer> {
  const directory = text(a.directory)
  if (!directory) return err("No folder.")
  const file = text(a.path)
  const target = file ? (path.isAbsolute(file) ? file : path.join(directory, file)) : directory
  try {
    statSync(target)
  } catch {
    return err(`${target} is no longer on this computer.`)
  }
  const uri = vscode.Uri.file(target)
  const inWorkspace = !!vscode.workspace.getWorkspaceFolder(uri)
  // The page names the path: only this window's own folders open without asking, and a folder elsewhere not at all.
  if (!file || isDirectory(target)) {
    if (!inWorkspace) return err("That folder is outside this workspace.")
    await vscode.commands.executeCommand("revealInExplorer", uri)
    await vscode.commands.executeCommand("workbench.view.explorer")
    return ok(null)
  }
  if (!inWorkspace) {
    const pick = await vscode.window.showWarningMessage(`Open ${target}? It is outside this folder.`, { modal: true }, "Open")
    if (pick !== "Open") return ok(null)
  }
  const line = typeof a.line === "number" && Number.isInteger(a.line) && a.line > 0 ? a.line - 1 : 0
  try {
    const doc = await vscode.workspace.openTextDocument(uri)
    await vscode.window.showTextDocument(doc, { selection: new vscode.Range(line, 0, line, 0), preview: false })
  } catch {
    // Not a text file (an image, a binary): VS Code picks the editor for it.
    await vscode.commands.executeCommand("vscode.open", uri)
  }
  return ok(null)
}
