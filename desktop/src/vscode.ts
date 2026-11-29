/**
 * The window as the VS Code extension's panel (vscode/webview/globals.ts sets the marker before
 * any module loads): the folder that VS Code window has open is where new sessions go, and they
 * work in it rather than in a worktree, so the editors show the agent's edits. Null in the
 * desktop app.
 */
type InVsCode = { folder: string | null }

export const inVsCode: InVsCode | null =
  (globalThis as unknown as { __ANYSOLA_VSCODE__?: InVsCode }).__ANYSOLA_VSCODE__ ?? null

/** The open VS Code window's folder (its first, in a multi-root workspace); null outside VS Code. */
export const workspaceFolder: string | null = inVsCode?.folder ?? null
