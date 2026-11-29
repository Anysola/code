import * as path from "node:path"
import { statSync } from "node:fs"

import * as vscode from "vscode"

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
      case "notify": {
        // The editor already shows what is on screen: only a window out of focus needs telling.
        if (!vscode.window.state.focused) {
          const title = text(a.title) ?? "Anysola Code"
          const body = text(a.body)
          void vscode.window.showInformationMessage(body ? `${title}: ${body}` : title)
        }
        return ok(null)
      }
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e))
  }
  return err(`unknown request: ${r.kind}`)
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
