// The page's one connection to the extension (vscode/PROTOCOL.md, "Webview <-> extension"). `acquireVsCodeApi()`
// throws when called twice, so everything goes through this module.
import type { Attachment, CoreEvent } from "../../../desktop/src/bridge"

interface VsCodeApi {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}
declare function acquireVsCodeApi(): VsCodeApi

const api = acquireVsCodeApi()

export type HostState = "starting" | "ready" | "crashed"
export type Nav = { t: "openSession"; sessionId: string } | { t: "newSession" } | { t: "account" }
/** The VS Code settings of `anysola.*`, as the extension reads them. */
export type Settings = { defaultMode: "ask" | "edits" | "auto" | "plan"; defaultModel: string; attachEditorContext: boolean }
export type EditorContext = { file: string | null; abs: string | null; selection: { start: number; end: number } | null; auto: boolean }

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
const pending = new Map<number, Pending>()
let next = 1

const listeners = {
  core: new Set<(e: CoreEvent) => void>(),
  host: new Set<(state: HostState, message?: string) => void>(),
  context: new Set<(c: EditorContext) => void>(),
  mention: new Set<(text: string) => void>(),
  nav: new Set<(m: Nav) => void>(),
  settings: new Set<(s: Settings) => void>(),
  sessions: new Set<(removed: string[] | "all" | null) => void>(),
  focus: new Set<() => void>(),
  windowFocused: new Set<() => void>(),
  auth: new Set<() => void>(),
  images: new Set<(images: Attachment[]) => void>(),
}

const isAttachment = (v: unknown): v is Attachment =>
  !!v && typeof v === "object" && typeof (v as Attachment).mime === "string" && typeof (v as Attachment).data === "string" && typeof (v as Attachment).name === "string"

window.addEventListener("message", (e: MessageEvent) => {
  // Only the extension's own page speaks here .
  if (e.origin !== window.origin || e.source === null) return
  const m = e.data as Record<string, unknown> | null
  if (!m || typeof m !== "object") return
  switch (m.t) {
    case "result": {
      const wait = pending.get(m.id as number)
      if (!wait) return
      pending.delete(m.id as number)
      if ("err" in m) wait.reject(m.err)
      else wait.resolve(m.ok)
      return
    }
    case "event":
      if (m.event === "core") for (const cb of [...listeners.core]) cb(m.payload as CoreEvent)
      // After a rename or delete anywhere: the lists are read again (a removed session is found by that read).
      else if (m.event === "sessionsChanged") for (const cb of [...listeners.sessions]) cb(null)
      // After a sign-in or sign-out anywhere.
      else if (m.event === "authChanged") for (const cb of [...listeners.auth]) cb()
      return
    case "focus":
      for (const cb of [...listeners.focus]) cb()
      return
    case "windowFocused":
      for (const cb of [...listeners.windowFocused]) cb()
      return
    case "host":
      for (const cb of [...listeners.host]) cb(m.state as HostState, m.message as string | undefined)
      return
    case "context":
      for (const cb of [...listeners.context]) cb({ file: (m.file as string | null) ?? null, abs: (m.abs as string | null) ?? null, selection: (m.selection as EditorContext["selection"]) ?? null, auto: m.auto !== false })
      return
    case "openSession":
      if (typeof m.sessionId === "string") for (const cb of [...listeners.nav]) cb({ t: "openSession", sessionId: m.sessionId })
      return
    case "newSession":
      for (const cb of [...listeners.nav]) cb({ t: "newSession" })
      return
    case "account":
      for (const cb of [...listeners.nav]) cb({ t: "account" })
      return
    case "settings": {
      const mode = m.defaultMode
      for (const cb of [...listeners.settings])
        cb({
          defaultMode: mode === "ask" || mode === "auto" || mode === "plan" ? mode : "edits",
          defaultModel: typeof m.defaultModel === "string" ? m.defaultModel : "",
          attachEditorContext: m.attachEditorContext !== false,
        })
      return
    }
    case "sessions":
      for (const cb of [...listeners.sessions]) cb(m.removed === "all" ? "all" : Array.isArray(m.removed) ? m.removed.filter((x): x is string => typeof x === "string") : null)
      return
    case "mention":
      if (typeof m.text === "string") for (const cb of [...listeners.mention]) cb(m.text)
      return
    // The draft's images as the extension kept them (after `hello`: the page was hidden and loaded again).
    case "draftImages":
      if (Array.isArray(m.images)) {
        const images = m.images.filter(isAttachment)
        for (const cb of [...listeners.images]) cb(images)
      }
      return
  }
})

function request(t: string, body: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    api.postMessage({ t, id, ...body })
  })
}

/** A command of the shared host (the same `invoke` the desktop's window makes). */
export function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return request("invoke", { cmd, args: args ?? {} }) as Promise<T>
}

export const openUrl = (url: string) => request("opener.url", { url }) as Promise<null>
export const openDiff = (ask: Record<string, unknown>) => request("openDiff", ask) as Promise<null>
export type PageCommand = "openTab" | "showLog" | "restart" | "openFolder" | "openSettings" | "openConfig" | "openInstructions" | "managePermissions" | "deleteAllSessions" | "renameSession"
/** `sessionId`: the session a command is about (`renameSession`); the extension checks it is one of the folder's. */
export const command = (name: PageCommand, sessionId?: string) => api.postMessage({ t: "cmd", name, ...(sessionId ? { sessionId } : {}) })
/** VS Code's own file dialog for images: the extension reads the files the user picked (never a path the page names). */
export const pickImages = () => request("pickImages", {}) as Promise<Attachment[]>
/** Files or folders dropped on the chat (VS Code's Explorer or editor tabs, as `uri-list`): the extension answers with
 * the mention text for them (only paths it would mention itself), or null. Image files dropped from the OS come as
 * `File`s and are read by the page. */
export const droppedUris = (uris: string[]) => request("droppedUris", { uris }) as Promise<string | null>
/** The draft's images, kept by the extension while the page is hidden (they are too big for the page's own state). */
export const rememberImages = (images: Attachment[]) => api.postMessage({ t: "draftImages", images })
/** A question in VS Code's own modal; true only when the user chose the action. */
export const confirm = (message: string, action: string, detail?: string) => request("confirm", { message, action, ...(detail ? { detail } : {}) }) as Promise<boolean>

const subscribe = <T,>(set: Set<T>, cb: T) => {
  set.add(cb)
  return () => void set.delete(cb)
}
export const onCore = (cb: (e: CoreEvent) => void) => subscribe(listeners.core, cb)
export const onHostState = (cb: (state: HostState, message?: string) => void) => subscribe(listeners.host, cb)
export const onContext = (cb: (c: EditorContext) => void) => subscribe(listeners.context, cb)
export const onNav = (cb: (m: Nav) => void) => subscribe(listeners.nav, cb)
export const onSettings = (cb: (s: Settings) => void) => subscribe(listeners.settings, cb)
export const onSessions = (cb: (removed: string[] | "all" | null) => void) => subscribe(listeners.sessions, cb)
export const onFocus = (cb: () => void) => subscribe(listeners.focus, cb)
export const onWindowFocused = (cb: () => void) => subscribe(listeners.windowFocused, cb)
export const onAuthChanged = (cb: () => void) => subscribe(listeners.auth, cb)
export const onMention = (cb: (text: string) => void) => subscribe(listeners.mention, cb)
export const onDraftImages = (cb: (images: Attachment[]) => void) => subscribe(listeners.images, cb)

/** What this page keeps across a reload of the window (the last session of its folder, the mode, the model). */
export const savedState = <T,>(): Partial<T> => (api.getState() as Partial<T> | undefined) ?? {}
export const saveState = (state: unknown) => api.setState(state)

/** Tells the extension this page is listening: it answers with the host's state and the editor's. */
export const hello = () => api.postMessage({ t: "hello" })
