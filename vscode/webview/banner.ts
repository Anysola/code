import { onHostState, reloadPage } from "./shim/host"

// The host process is not the window's business, so its state is shown outside the React tree.
// A restart brings a fresh host with no sessions running: the window reloads to match.
const banner = document.createElement("div")
banner.setAttribute("role", "alert")
banner.hidden = true
banner.style.cssText =
  "position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:8px 12px;font:13px system-ui,sans-serif;" +
  "background:var(--vscode-inputValidation-errorBackground,#5a1d1d);color:var(--vscode-foreground,#fff);" +
  "border-bottom:1px solid var(--vscode-inputValidation-errorBorder,#be1100)"
document.addEventListener("DOMContentLoaded", () => document.body.append(banner))

let lost = false
onHostState((state, message) => {
  if (state === "crashed") {
    lost = true
    banner.textContent = message
      ? `Anysola Code stopped: ${message} Run "Anysola Code: Restart" from the Command Palette.`
      : 'Anysola Code stopped. Run "Anysola Code: Restart" from the Command Palette.'
    banner.hidden = false
  } else if (state === "ready" && lost) {
    reloadPage()
  } else if (state === "ready") {
    banner.hidden = true
  }
})
