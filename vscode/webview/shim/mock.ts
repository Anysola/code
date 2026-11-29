// bridge.ts reaches the browser mock only when `__TAURI_INTERNALS__` is missing, which the
// webview entry rules out. The stub keeps the 70 KB mock out of the bundle.
export function mockBridge(): never {
  throw new Error("The mock bridge is not part of the VS Code build.")
}
