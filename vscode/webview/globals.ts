// Evaluated before the window's modules: desktop/src/bridge.ts decides between the Tauri bridge
// and the browser mock when it loads, by looking for this key. The value is never read: every
// @tauri-apps/* import is aliased to a shim in ./shim.
;(window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {}

// The window runs as the VS Code panel (desktop/src/vscode.ts): the folder this VS Code window has
// open, which the extension writes on the page.
;(window as unknown as { __ANYSOLA_VSCODE__: { folder: string | null } }).__ANYSOLA_VSCODE__ = {
  folder: document.documentElement.dataset.anysolaFolder || null,
}
