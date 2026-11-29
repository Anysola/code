// The window as a VS Code webview. Build: `cd desktop && npx vite build --config vite.vscode.config.ts`.
// Lives here so its imports resolve from desktop/node_modules; everything else is in ../vscode.
import { fileURLToPath } from "node:url"

import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url))
const shim = (name: string) => at(`../vscode/webview/shim/${name}.ts`)

export default defineConfig({
  // desktop/ stays the root so Tailwind scans desktop/src. No HTML page: the extension writes it
  // from manifest.json (strict CSP, webview URIs).
  root: at("."),
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    {
      // bridge.ts's `import("./mock")` (browser-only) becomes a stub.
      name: "anysola-no-mock",
      enforce: "pre",
      resolveId(id, importer) {
        if (id === "./mock" && importer && /[\\/]src[\\/]bridge\.ts$/.test(importer)) return shim("mock")
      },
    },
  ],
  clearScreen: false,
  resolve: {
    alias: [
      { find: /^@tauri-apps\/api\/core$/, replacement: shim("core") },
      { find: /^@tauri-apps\/api\/event$/, replacement: shim("event") },
      { find: /^@tauri-apps\/api\/window$/, replacement: shim("window") },
      { find: /^@tauri-apps\/plugin-dialog$/, replacement: shim("plugin-dialog") },
      { find: /^@tauri-apps\/plugin-opener$/, replacement: shim("plugin-opener") },
    ],
  },
  build: {
    target: "es2022",
    outDir: at("../vscode/extension/webview"),
    emptyOutDir: true,
    manifest: "manifest.json",
    // One chunk, no modulepreload helper inline: the CSP allows only the nonce'd script.
    modulePreload: false,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      input: at("../vscode/webview/entry.ts"),
      output: { codeSplitting: false },
    },
  },
})
