import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"

import * as vscode from "vscode"

type Entry = { file: string; css?: string[]; isEntry?: boolean }

/**
 * The page for one webview: the built entry from vite's manifest, under a strict CSP. `folder`: the
 * VS Code window's folder, where new sessions go. `native`: the chat panel (vscode/panel), which takes
 * VS Code's own theme; otherwise the desktop's window (vscode/webview), which has its own.
 */
export function webviewHtml(webview: vscode.Webview, root: vscode.Uri, folder: string | null, native = false): string {
  const manifest = JSON.parse(readFileSync(vscode.Uri.joinPath(root, "manifest.json").fsPath, "utf8")) as Record<string, Entry>
  const entry = Object.values(manifest).find((e) => e.isEntry)
  if (!entry) throw new Error("no entry in manifest.json")
  const uri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(root, file)).toString()
  const nonce = randomBytes(16).toString("base64")
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `img-src ${webview.cspSource} data: blob:`,
    `font-src ${webview.cspSource} data:`,
    `media-src ${webview.cspSource} data: blob:`,
    `connect-src ${webview.cspSource}`,
    // The window's preview of a local dev server (desktop/src/preview.tsx).
    ...(native ? [] : ["frame-src http://localhost:* http://127.0.0.1:*"]),
  ].join("; ")
  const styles = (entry.css ?? []).map((f) => `<link rel="stylesheet" href="${uri(f)}">`).join("\n    ")
  return `<!doctype html>
<html lang="en"${native ? "" : ' class="dark" data-theme="dark"'}${folder ? ` data-anysola-folder="${attr(folder)}"` : ""}>
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Anysola Code</title>
    ${styles}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" nonce="${nonce}" src="${uri(entry.file)}"></script>
  </body>
</html>`
}

/** Text for a double-quoted HTML attribute. */
function attr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}
