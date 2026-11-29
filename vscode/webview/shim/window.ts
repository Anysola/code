// The editor tab belongs to VS Code: the window's own controls do nothing.
export function getCurrentWindow() {
  return {
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: async () => {},
  }
}
