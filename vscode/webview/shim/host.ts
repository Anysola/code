// The one connection between the window and the extension. `acquireVsCodeApi()` throws when
// called twice, so every shim goes through this module.

interface VsCodeApi {
  postMessage(message: unknown): void
  setState(state: unknown): void
}
declare function acquireVsCodeApi(): VsCodeApi

const api = acquireVsCodeApi()

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
const pending = new Map<number, Pending>()
const coreListeners = new Set<(payload: unknown) => void>()
const hostListeners = new Set<(state: string, message?: string) => void>()
let next = 1

window.addEventListener("message", (e: MessageEvent) => {
  // Only the extension's own page speaks here. VS Code delivers its messages from a window that is
  // neither `window.parent` nor `window` (measured in 1.148), so the source cannot be pinned; the origin can:
  // the preview iframe of a local dev server is another origin (http://localhost) and could otherwise forge
  // results and events. A frame of our own page is refused as well.
  if (e.origin !== window.origin || e.source === null) return
  for (let i = 0; i < window.frames.length; i++) if (e.source === window.frames[i]) return
  const m = e.data as Record<string, unknown> | null
  if (!m || typeof m !== "object") return
  switch (m.t) {
    case "result": {
      const id = m.id as number
      const wait = pending.get(id)
      if (!wait) return
      pending.delete(id)
      // Tauri rejects with the command's error value as is (a string for most commands).
      if ("err" in m) wait.reject(m.err)
      else wait.resolve(m.ok)
      return
    }
    case "event":
      if (m.event === "core") for (const cb of [...coreListeners]) cb(m.payload)
      return
    case "host":
      for (const cb of [...hostListeners]) cb(m.state as string, m.message as string | undefined)
      return
  }
})

/** Sends `{t, id, ...body}` and settles on the matching `{t:"result"}`. */
export function request(t: string, body: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    api.postMessage({ t, id, ...body })
  })
}

/** Asks the extension to rebuild this page. `location.reload()` leaves a VS Code webview blank: its content is injected into the frame, not fetched. */
export function reloadPage(): void {
  api.postMessage({ t: "reload" })
}

export function onCore(cb: (payload: unknown) => void): () => void {
  coreListeners.add(cb)
  return () => void coreListeners.delete(cb)
}

export function onHostState(cb: (state: string, message?: string) => void): () => void {
  hostListeners.add(cb)
  return () => void hostListeners.delete(cb)
}

// A panel restored after a reload is only rebuilt by VS Code when it has state to hand back.
api.setState({ anysola: 1 })
// Tells the extension this page is listening, which answers with the host's state.
api.postMessage({ t: "hello" })
