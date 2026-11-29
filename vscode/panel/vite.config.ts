// Build: `cd vscode/panel && npx vite build`. No HTML page: the extension writes it from manifest.json
// (strict CSP, webview URIs), as it does for the full view.
import { fileURLToPath } from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  root: at("."),
  base: "./",
  plugins: [react()],
  clearScreen: false,
  build: {
    target: "es2022",
    outDir: at("../extension/panel"),
    emptyOutDir: true,
    manifest: "manifest.json",
    modulePreload: false,
    rolldownOptions: {
      input: at("./src/main.tsx"),
      output: { codeSplitting: false },
    },
  },
})
