// The panel's one store: what the shared host says (sessions, a conversation, the asks waiting for an
// answer) and what the user is doing (draft, mode, menus). The shapes are the desktop's (`desktop/src/bridge.ts`);
// the logic is a small mirror of `desktop/src/store.ts` for one conversation in one folder.
import { useSyncExternalStore } from "react"

import type {
  Account,
  CoreEvent,
  ErrorKind,
  FormAnswer,
  Info,
  Item,
  Mode,
  Opened,
  Palette,
  PendingRequest,
  PermissionReply,
  Queued,
  SendRequest,
  SessionRow,
  TrustItem,
  TrustKind,
  View,
} from "../../../desktop/src/bridge"
import { withPackUse } from "../../../desktop/src/tokens"
import { samePath } from "../../extension/src/paths.ts"
import { mentionOf } from "./logic"
import { confirm, hello, invoke, onAuthChanged, onContext, onCore, onFocus, onHostState, onMention, onNav, onSessions, onSettings, openUrl, saveState, savedState, type EditorContext, type HostState, type Nav, type Settings } from "./host"

export type PickedMode = Mode | "plan"

export type Status =
  | { kind: "idle" }
  | { kind: "working"; since: number }
  | { kind: "retrying"; attempt: number; error: string }
  | { kind: "failed"; error: string; errorKind?: ErrorKind; /** The message never started and came back to the box. */ unsent?: boolean }
  | { kind: "stopped" }

/** Text a reply is writing, from `text` / `reasoning` events, until the stored message takes over. */
export type Live = { key: string; kind: "text" | "reasoning"; text: string }

export type Chat = {
  directory: string
  sessionId: string | null
  title: string
  items: Item[]
  live: Live[]
  queued: Queued[]
  status: Status
  stopping: boolean
  /** The first read of an opened session is on its way. */
  loading: boolean
  /** The first message is making the session: a second one waits for its id. */
  creating: boolean
}

/** Something that arrives for the message box. The box is the one writer of its text: these are applied by it, in order,
 * when it is on the page (an operation that arrives while it is not waits for it). */
export type DraftOp = { id: number; kind: "mention" | "restore" | "edit"; text: string }

export type Login = { url: string; code: string } | { starting: true } | null

export type State = {
  host: HostState
  hostMessage: string | null
  auth: "loading" | "in" | "out" | "fault"
  /** Why the sign-in is asked for again, or what the data fault is. */
  authNote: string | null
  login: Login
  folder: string | null
  sessions: SessionRow[]
  chat: Chat | null
  info: Info | null
  mode: PickedMode
  asks: PendingRequest[]
  account: Account | null
  editor: EditorContext
  /** The editor chip the user closed (its key), so it stays away until the editor changes. */
  dismissed: string | null
  /** An editor chip the user chose to send although it is not attached by itself (outside the folder, or a key file). */
  optIn: string | null
  /** What the editor was when the last message of this session went, so the chip is only sent when it changed. */
  sentEditor: string | null
  /** Mentions and unsent messages waiting for the message box. */
  ops: DraftOp[]
  /** A message that never went, kept aside while the box holds other text: offered with Restore. */
  unsent: string | null
  /** The message box is asked to take focus (counts up). */
  focus: number
  /** The account could not be read: the service is out of reach. */
  offline: boolean
  /** The model picker is asked to open (counts up). */
  pickModel: number
  notice: string | null
  palette: Palette | null
  /** The VS Code settings of `anysola.*`. */
  settings: Settings
  /** The chat, or the account and usage page. */
  page: "chat" | "account"
  /** What the folder's project files want to run, with the user's answer for each. */
  trust: TrustItem[]
}

const ROOT = document.documentElement
const FOLDER = ROOT.dataset.anysolaFolder || null

let state: State = {
  host: "starting",
  hostMessage: null,
  auth: "loading",
  authNote: null,
  login: null,
  folder: FOLDER,
  sessions: [],
  chat: null,
  info: null,
  mode: "edits",
  asks: [],
  account: null,
  editor: { file: null, abs: null, selection: null, auto: true },
  dismissed: null,
  optIn: null,
  sentEditor: null,
  ops: [],
  unsent: null,
  focus: 0,
  offline: false,
  pickModel: 0,
  notice: null,
  palette: null,
  settings: { defaultMode: "edits", defaultModel: "", attachEditorContext: true },
  page: "chat",
  trust: [],
}

const subs = new Set<() => void>()
function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }
  for (const f of [...subs]) f()
}
export const getState = () => state
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (cb) => (subs.add(cb), () => void subs.delete(cb)),
    () => select(state)
  )
}

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e))
const sameFolder = samePath

function setChat(patch: Partial<Chat> | ((c: Chat) => Partial<Chat>), sessionId?: string | null) {
  set((s) => {
    if (!s.chat) return {}
    if (sessionId !== undefined && s.chat.sessionId !== sessionId) return {}
    return { chat: { ...s.chat, ...(typeof patch === "function" ? patch(s.chat) : patch) } }
  })
}

/** The message being typed: kept with the page's state, because a hidden page is not kept alive and loads again. */
let typed = ""
export const rememberText = (text: string) => {
  typed = text
  persist()
}
export const restoredText = () => savedState<Saved>().draft ?? ""

/** The last message sent, per session (`new` before the first one has an id), so a refused one comes back after a hide. */
let sent: Record<string, string> = {}
const NEW = "new"
function rememberSent(key: string, text: string) {
  delete sent[key]
  sent[key] = text
  for (const k of Object.keys(sent).slice(0, -20)) delete sent[k]
  persist()
}

function persist() {
  const s = state
  const fresh = s.chat?.sessionId == null
  saveState({
    folder: s.folder,
    sessionId: s.chat?.sessionId ?? null,
    mode: s.mode,
    draft: typed,
    sent,
    // A model picked before the first message (the session does not exist yet to hold it).
    model: fresh ? (s.info?.modelId ?? null) : null,
    variant: fresh ? (s.info?.variant ?? null) : null,
  })
}

const emptyChat = (directory: string): Chat => ({
  directory,
  sessionId: null,
  title: "",
  items: [],
  live: [],
  queued: [],
  status: { kind: "idle" },
  stopping: false,
  loading: false,
  creating: false,
})

// ---------------------------------------------------------------------------
// Start: host, sign-in, the folder's sessions
// ---------------------------------------------------------------------------

let booted = false
let lost = false
/** After a sign-in the panel starts on an empty session instead of the one it had before. */
let fresh = false
/** A navigation that arrived while the page was still booting (`openSession`, a new session, the account page):
 * applied at the end of `load()`, over the session the page had saved. */
let pendingNav: Nav | null = null
let navReady = false
let booting: Promise<void> | null = null

let ops = 0
function pushOp(kind: DraftOp["kind"], text: string) {
  if (text) set((s) => ({ ops: [...s.ops, { id: ++ops, kind, text }] }))
}
/** The message box takes what waits for it. */
export function takeOps(): DraftOp[] {
  const taken = state.ops
  if (taken.length) set({ ops: [] })
  return taken
}
export const setUnsent = (unsent: string | null) => set({ unsent })

let focusWanted = false
/** Asks for the message box's focus; kept until the box is on the page. */
export function wantFocus() {
  focusWanted = true
  set((s) => ({ focus: s.focus + 1 }))
}
export function takeFocus(): boolean {
  const was = focusWanted
  focusWanted = false
  return was
}

export function start() {
  onHostState((host, hostMessage) => {
    set({ host, hostMessage: hostMessage ?? null })
    if (host === "crashed") lost = true
    // A new host has no turns running: everything is read again.
    if (host === "ready" && (lost || !booted)) {
      lost = false
      booted = true
      void boot()
    }
  })
  onCore(onEvent)
  onContext((editor) => set({ editor }))
  onMention((text) => pushOp("mention", text))
  onFocus(wantFocus)
  onSettings(applySettings)
  onSessions((removed) => {
    // A session that was listed and is not any more was deleted; one the list never had (just made) is not.
    const listed = state.sessions.some((r) => r.id === state.chat?.sessionId)
    void loadSessions().then((rows) => {
      const chat = state.chat
      if (!chat?.sessionId) return
      if (removed === "all") return void newSession()
      if (Array.isArray(removed) ? removed.includes(chat.sessionId) : listed && !rows.some((r) => r.id === chat.sessionId)) return void newSession()
      const row = rows.find((r) => r.id === chat.sessionId)
      if (row && row.title !== chat.title) setChat({ title: row.title }, chat.sessionId)
    })
  })
  onAuthChanged(() => void authChanged())
  onNav((m) => {
    if (!navReady) {
      pendingNav = m
      return
    }
    void navigate(m)
  })
  hello()
}

async function navigate(m: Nav): Promise<boolean> {
  if (m.t === "account") {
    showAccount()
    return true
  }
  if (m.t === "newSession") {
    await startNewSession()
    return true
  }
  let row = state.sessions.find((r) => r.id === m.sessionId)
  if (!row) row = (await loadSessions()).find((r) => r.id === m.sessionId)
  if (!row || state.auth !== "in") return false
  set({ page: "chat" })
  await openSession(row)
  return true
}

/** Signed in or out in some window: this one follows. */
async function authChanged() {
  let signedIn: boolean
  try {
    const status = await invoke<{ signedIn: boolean; fault?: { message: string } | null }>("auth_status")
    // The account's data is unreadable: neither signed in nor signed out.
    if (status.fault) {
      if (state.auth === "in") clearSignedIn("fault", status.fault.message)
      else set({ auth: "fault", authNote: status.fault.message })
      return
    }
    signedIn = status.signedIn
  } catch {
    return
  }
  if (signedIn && state.auth === "in") return void loadAccount()
  if (signedIn) {
    // This window's own sign-in finishes by itself; a code waiting here is no use any more when it happened elsewhere.
    if (state.login && "code" in state.login) await cancelSignIn()
    else if (state.login) return
    // Just signed in: an empty session, as after a sign-in here. (A page that is only starting keeps its saved one.)
    if (state.auth === "out") fresh = true
    return void boot()
  }
  if (state.auth === "in" || state.auth === "fault") clearSignedIn()
}

function clearSignedIn(auth: "out" | "fault" = "out", note: string | null = null) {
  navReady = false
  pendingNav = null
  // What belonged to the account that is gone: running turns, kept messages, a first message still being made.
  busy.clear()
  sent = {}
  creating = false
  creatingId = null
  stopAfterCreate = false
  stopOnStart = null
  set({ auth, authNote: note, chat: null, sessions: [], asks: [], account: null, trust: [], page: "chat", info: null, unsent: null })
  persist()
}

function boot(): Promise<void> {
  // One boot at a time: a sign-in here and the event of it from the extension would be two.
  booting ??= run().finally(() => (booting = null))
  return booting
}

async function run() {
  navReady = false
  try {
    const status = await invoke<{ signedIn: boolean; fault?: { message: string } | null }>("auth_status")
    if (status.fault) return set({ auth: "fault", authNote: status.fault.message })
    if (!status.signedIn) return set({ auth: "out", authNote: null })
    set({ auth: "in", authNote: null })
    await load()
  } catch (e) {
    set({ auth: "fault", authNote: message(e) })
  }
}

type Saved = { folder: string | null; sessionId: string | null; mode: PickedMode; draft: string; model: string | null; variant: string | null; sent: Record<string, string> }

async function load() {
  const folder = state.folder
  if (!folder) {
    navReady = true
    pendingNav = null
    return set({ chat: null })
  }
  const saved = savedState<Saved>()
  void loadAccount()
  void loadPalette()
  void loadTrust()
  set({ mode: saved.mode ?? state.settings.defaultMode })
  typed = saved.draft ?? ""
  sent = saved.sent && typeof saved.sent === "object" ? saved.sent : {}
  const rows = await loadSessions()
  const same = !fresh && saved.folder === folder
  const again = same && saved.sessionId ? rows.find((r) => r.id === saved.sessionId) : undefined
  fresh = false
  // What was asked for meanwhile wins over the saved session; from here on navigation applies at once.
  const nav = pendingNav
  pendingNav = null
  navReady = true
  if (nav && nav.t !== "account" && (await navigate(nav))) return
  if (again) await openSession(again)
  // A page that was hidden before its first message was sent: the mode and the model picked come back.
  else await newSession(same && !saved.sessionId ? saved : undefined)
  // The account page opens over the chat, which is there to go back to.
  if (nav?.t === "account") showAccount()
}

/** The model a new session starts with from the setting: an id or a name, as the account lists them. */
function modelFor(info: Info, wanted: string): string | null {
  const w = wanted.trim().toLowerCase()
  if (!w) return null
  return info.models.find((m) => m.id.toLowerCase() === w || m.name.toLowerCase() === w || m.id.toLowerCase().endsWith(`/${w}`))?.id ?? null
}

/** A change of the VS Code settings: new sessions use it, and so does an empty one that is waiting. */
function applySettings(next: Settings) {
  const before = state.settings
  set({ settings: next })
  const chat = state.chat
  if (!chat || chat.sessionId !== null || chat.items.length > 0) return
  if (next.defaultMode !== before.defaultMode) void pickMode(next.defaultMode)
  if (next.defaultModel !== before.defaultModel && state.info) {
    const id = modelFor(state.info, next.defaultModel)
    if (id) void pickModel(id)
  }
}

export async function loadTrust() {
  const directory = state.folder
  if (!directory) return
  try {
    set({ trust: await invoke<TrustItem[]>("trust", { directory }) })
  } catch {
    // No card then: nothing is applied that was not allowed.
  }
}

/** Records the user's answer for what one project file asks, as it is now; a file that changed meanwhile is shown again. */
export async function answerTrust(items: TrustItem[], allow: boolean): Promise<string | null> {
  const directory = state.folder
  if (!directory) return null
  try {
    set({ trust: await invoke<TrustItem[]>("trust_answer", { directory, items: items.map(({ path, kind, digest }) => ({ path, kind, digest })), allow }) })
    // What it runs or reads comes with the answer: the commands, the servers.
    void loadPalette()
    return null
  } catch (e) {
    void loadTrust()
    return message(e)
  }
}

export type { TrustKind }

export function showAccount() {
  set({ page: "account" })
  void loadAccount()
}
export const showChat = () => {
  set({ page: "chat" })
  void loadAccount()
}

export async function loadSessions(): Promise<SessionRow[]> {
  const folder = state.folder
  if (!folder) return []
  try {
    const all = await invoke<SessionRow[]>("sessions")
    const rows = all.filter((r) => sameFolder(r.directory, folder)).sort((a, b) => b.updated - a.updated)
    set({ sessions: rows })
    // A subagent's turn (it has no row of its own) or a deleted session must not stay "running" for the sign-out warning.
    const known = new Set(rows.map((r) => r.id))
    for (const id of [...busy]) if (!known.has(id) && id !== state.chat?.sessionId) busy.delete(id)
    return rows
  } catch {
    return state.sessions
  }
}

export async function loadPalette() {
  const directory = state.folder
  if (!directory) return
  try {
    set({ palette: await invoke<Palette>("palette", { directory }) })
  } catch {
    // The / menu then has only the built-in actions.
  }
}

export async function loadAccount() {
  try {
    const account = await invoke<Account>("account")
    set({ account, offline: false })
  } catch {
    // The hint is optional; the banner says the service is out of reach.
    set({ offline: true })
  }
}

/** The offline banner's Retry: reads the account again, and sends again a message whose turn failed for it. */
export async function retryConnection() {
  await loadAccount()
  const chat = state.chat
  // The service answers again: the banner goes, whether or not there is a message to send again.
  if (!state.offline && chat?.status.kind === "failed" && chat.status.errorKind === "offline") setChat({ status: { kind: "idle" } })
  if (state.offline || !chat?.sessionId || chat.status.kind !== "failed" || chat.status.errorKind !== "offline" || chat.status.unsent) return
  // A message that never started came back to the box (`unsent`); only one the turn failed on is sent again.
  const last = [...chat.items].reverse().find((i) => i.kind === "user")
  const tail = chat.items[chat.items.length - 1]
  if (!last || last.kind !== "user" || last.declined || (tail?.kind === "error" && tail.retry === false)) return
  const sessionId = chat.sessionId
  setChat({ status: { kind: "working", since: Date.now() } }, sessionId)
  try {
    await invoke("resend", { directory: chat.directory, sessionId, messageId: last.id, text: null, mode: state.mode === "plan" ? "edits" : state.mode })
    void refresh(sessionId)
  } catch (e) {
    setChat({ status: { kind: "failed", error: message(e) } }, sessionId)
  }
}

/** "Choose another model": the composer's picker opens. */
export const chooseModel = () => set((s) => ({ pickModel: s.pickModel + 1 }))

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

export async function signIn() {
  set({ login: { starting: true }, authNote: null })
  try {
    const login = await invoke<{ url: string; code: string }>("login_start")
    set({ login })
    void openUrl(login.url).catch(() => undefined)
    const done = await invoke<{ signedIn: boolean }>("login_wait")
    set({ login: null })
    if (done.signedIn) {
      fresh = true
      await boot()
    }
  } catch (e) {
    // A cancel ends the wait with an error as well.
    if (state.login) set({ login: null, authNote: message(e) })
  }
}

export async function cancelSignIn() {
  set({ login: null })
  await invoke("login_cancel").catch(() => undefined)
}

/** Signs out. `expired`: the sign-in is already gone ("Sign in again"): nothing to confirm, and a failed revoke is no reason to stay. */
export async function signOut(expired = false) {
  const chat = state.chat
  if (!expired && (busy.size > 0 || (chat && (chat.status.kind === "working" || chat.status.kind === "retrying" || chat.creating)))) {
    const ok = await confirm("Sign out?", "Sign out", "Signing out stops running sessions in every VS Code window.")
    if (!ok) return
  }
  try {
    const done = await invoke<{ signedIn?: boolean } | null>("logout")
    // Another sign-in (a key in the environment) can stay: then this is not signed out.
    if (done?.signedIn && !expired) return set({ notice: "You're still signed in: another sign-in on this computer is still in use." })
  } catch (e) {
    // The sign-out did not happen: the page stays as it is.
    if (!expired) return set({ notice: message(e) })
  }
  clearSignedIn()
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/** A session opened (or the page loaded again) after a turn that failed for something that stays (a model it can't use, an account refused): the banner explains it again. */
function trailingError(items: Item[]): Status | null {
  const last = items[items.length - 1]
  return last?.kind === "error" && (last.errorKind === "model" || last.errorKind === "access") ? { kind: "failed", error: last.message, errorKind: last.errorKind } : null
}

function applyOpened(o: Opened) {
  if (o.busy) busy.add(o.session.id)
  else busy.delete(o.session.id)
  const busy_ = o.busy
  setChat(
    (c) => ({
      title: o.session.title,
      items: o.view.items,
      queued: o.view.queued ?? [],
      loading: false,
      status: busy_ ? (c.status.kind === "working" ? c.status : { kind: "working", since: Date.now() }) : c.status.kind === "failed" ? c.status : trailingError(o.view.items) ?? { kind: "idle" },
    }),
    o.session.id
  )
  set({ info: o.info, asks: o.pending })
}

export async function openSession(row: SessionRow) {
  const directory = row.directory
  set({ chat: { ...emptyChat(directory), sessionId: row.id, title: row.title, loading: true }, asks: [], sentEditor: null, unsent: null })
  persist()
  try {
    const o = await invoke<Opened>("open_session", { directory, sessionId: row.id })
    if (state.chat?.sessionId !== row.id) return
    applyOpened(o)
    // The agent a session ran last decides the picker (Plan is an agent).
    if (o.info.agent === "plan") set({ mode: "plan" })
    else if (state.mode === "plan") set({ mode: "edits" })
  } catch (e) {
    setChat({ loading: false, status: { kind: "failed", error: message(e) } }, row.id)
  }
}

export async function newSession(restore?: Partial<Pick<Saved, "mode" | "model" | "variant">>) {
  // The folder as the host already knows it from this folder's sessions (its spelling of a drive letter or slashes), else as VS Code gave it.
  const directory = state.sessions[0]?.directory ?? state.folder
  if (!directory) return
  // The session itself is made by the first message.
  const mode = restore?.mode ?? state.settings.defaultMode
  void loadAccount()
  set({ chat: emptyChat(directory), asks: [], sentEditor: null, unsent: null, mode, page: "chat" })
  stopAfterCreate = false
  persist()
  try {
    let info = await invoke<Info>("folder_info", { directory })
    // The model: the one picked before (a page loaded again), else the setting, else the account's default.
    const id = (restore?.model && info.models.some((m) => m.id === restore.model) ? restore.model : null) ?? modelFor(info, state.settings.defaultModel)
    if (id) {
      const model = info.models.find((m) => m.id === id)!
      const variant = restore?.model === id && restore.variant && model.efforts.includes(restore.variant) ? restore.variant : null
      info = { ...info, modelId: id, model: model.name, variant }
    }
    if (mode === "plan") info = { ...info, agent: "plan" }
    if (state.chat?.sessionId === null) set({ info })
    persist()
  } catch (e) {
    set({ notice: message(e) })
  }
}

/** "New session" from the page: an empty chat with the message box ready. */
export async function startNewSession() {
  await newSession()
  wantFocus()
}

let reads = 0
async function refresh(sessionId: string) {
  const chat = state.chat
  if (!chat || chat.sessionId !== sessionId) return
  const n = ++reads
  try {
    const view = await invoke<View>("transcript", { directory: chat.directory, sessionId })
    if (n !== reads) return
    setChat(
      (c) => ({
        items: view.items,
        queued: view.queued ?? [],
        // Only the same message's stored text ends its streaming: another turn may say the same words.
        live: c.live.filter((l) => {
          const message = l.key.slice(0, l.key.lastIndexOf(":") + 1)
          return !view.items.some((i) => "text" in i && i.text === l.text && i.id.startsWith(message))
        }),
      }),
      sessionId
    )
  } catch {
    // The next event reads again.
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined
function refreshSoon(sessionId: string) {
  if (refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void refresh(sessionId)
  }, 120)
}

/** After lost events, or a session that began before its id was known: busy, what waits, the text. */
async function reconcile(sessionId: string) {
  const chat = state.chat
  if (!chat || chat.sessionId !== sessionId) return
  try {
    const o = await invoke<Opened>("open_session", { directory: chat.directory, sessionId })
    if (state.chat?.sessionId !== sessionId) return
    applyOpened(o)
    setChat((c) => ({ live: c.live.filter((l) => !o.view.items.some((i) => "text" in i && i.text === l.text)) }), sessionId)
  } catch {
    // Events go on.
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/** What the editor chip says, as the text that goes with a message. */
export function editorMention(e: EditorContext): string | null {
  if (!e.file) return null
  const sel = e.selection
  return `${mentionOf(e.file)}${sel ? ` (lines ${sel.start}${sel.end > sel.start ? `-${sel.end}` : ""})` : ""}`
}
export const editorKey = (e: EditorContext) => (e.file ? `${e.file}:${e.selection ? `${e.selection.start}-${e.selection.end}` : ""}` : null)

let creating = false
/** The session the first message made, once `created` named it (Stop on another session is not deferred). */
let creatingId: string | null = null
/** Stop was pressed while the first message was still making its session: it stops it once the id is known. */
let stopAfterCreate = false
/** A deferred Stop is sent again when its session's turn starts: `prompt` can answer before the turn is registered. */
let stopOnStart: { directory: string; sessionId: string } | null = null

/** True when the message went (or was handed to the host); false when it was not taken and its text stays in the box. */
export async function send(text: string, withEditor: boolean): Promise<boolean> {
  const chat = state.chat
  if (!chat || !text.trim()) return false
  const first = chat.sessionId === null
  // A second message while the first is making its session has nowhere to go yet: it stays in the box.
  if (first && creating) {
    pushOp("restore", text)
    return false
  }
  const mention = withEditor ? editorMention(state.editor) : null
  const full = mention ? `${mention}\n\n${text}` : text
  rememberSent(chat.sessionId ?? NEW, text)
  if (first) {
    creating = true
    stopAfterCreate = false
    setChat({ creating: true })
  }
  const running = chat.status.kind === "working" || chat.status.kind === "retrying"
  // A message sent into a running turn waits in its queue: the status stays as it is.
  if (!running) setChat({ status: { kind: "working", since: Date.now() } })
  const editorSent = withEditor ? editorKey(state.editor) : null
  const info = state.info
  const command = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  const known = command && state.palette?.commands.some((c) => c.name === command[1])
  const skills = (state.palette?.skills ?? [])
    .map((k) => k.name)
    .filter((name) => new RegExp(`(^|\\s)@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`).test(full))
  const request: SendRequest = {
    sessionId: chat.sessionId,
    text: full,
    mode: state.mode === "plan" ? "edits" : state.mode,
    model: first ? (info?.modelId ?? null) : null,
    variant: first ? (info?.variant ?? null) : null,
    agent: first ? (info?.agent ?? (state.mode === "plan" ? "plan" : null)) : null,
    files: [],
    skills,
    // Always the open folder, so the editors show the agent's edits: never a worktree from here.
    place: "folder",
  }
  try {
    const { sessionId } = known
      ? await invoke<{ sessionId: string }>("run_command", {
          directory: chat.directory,
          request: {
            sessionId: request.sessionId,
            name: command![1]!,
            arguments: command![2] ?? "",
            mode: request.mode,
            model: request.model,
            variant: request.variant,
            agent: request.agent,
            place: "folder",
          },
        })
      : await invoke<{ sessionId: string; queued: boolean }>("prompt", { directory: chat.directory, request })
    // The editor's file counts as sent only now that the message went.
    if (editorSent && state.chat && (state.chat.sessionId === sessionId || first)) set({ sentEditor: editorSent })
    if (first) adopt(sessionId)
    if (first && stopAfterCreate) {
      // Stop was pressed while the session was being made: stop it now, and again when its turn starts in case
      // the turn was not registered yet when this answer came.
      stopAfterCreate = false
      stopOnStart = { directory: chat.directory, sessionId }
      void stopNow(chat.directory, sessionId)
    }
    void refresh(sessionId)
    void reconcile(sessionId)
    return true
  } catch (e) {
    pushOp("restore", text)
    // `failed.kind` is only known from an event; the text of an unreachable service says it as well.
    setChat(running ? { stopping: false } : { stopping: false, status: { kind: "failed", error: message(e) } })
    if (first) stopAfterCreate = false
    return true
  } finally {
    if (first) {
      creating = false
      creatingId = null
      setChat({ creating: false })
    }
  }
}

function adopt(sessionId: string) {
  if (creating) creatingId = sessionId
  if (state.chat?.sessionId) return
  setChat({ sessionId, creating: false })
  // The text kept under "new" belongs to this session now.
  if (sent[NEW] !== undefined) {
    sent[sessionId] = sent[NEW]!
    delete sent[NEW]
  }
  persist()
  void loadSessions()
  // A Stop pressed meanwhile waits for `prompt` to answer: the turn is only registered then (see `send`).
}

export async function compact() {
  const chat = state.chat
  if (!chat?.sessionId) return set({ notice: "There's nothing to compact yet." })
  setChat({ status: { kind: "working", since: Date.now() } })
  try {
    await invoke("compact", { directory: chat.directory, sessionId: chat.sessionId })
  } catch (e) {
    setChat({ status: { kind: "failed", error: message(e) } })
  }
}

export async function interrupt() {
  const chat = state.chat
  if (!chat) return
  // The first message is still making its session (even if its id is known: `created` comes before the turn is
  // registered, so a stop now would be lost): Stop takes effect when `prompt` answers.
  if (creating && (!chat.sessionId || chat.sessionId === creatingId)) {
    stopAfterCreate = true
    setChat({ stopping: true })
    return
  }
  if (!chat.sessionId) return
  await stopNow(chat.directory, chat.sessionId)
}

async function stopNow(directory: string, sessionId: string) {
  setChat({ stopping: true }, sessionId)
  try {
    await invoke("interrupt", { directory, sessionId })
  } catch (e) {
    // Still running: the button works again.
    setChat({ stopping: false }, sessionId)
    set({ notice: message(e) })
  }
}

export async function cancelQueued(q: Queued) {
  const chat = state.chat
  if (!chat?.sessionId) return
  try {
    const view = await invoke<View | null>("queue_cancel", { directory: chat.directory, sessionId: chat.sessionId, id: q.id })
    if (view) setChat({ queued: view.queued ?? [] }, chat.sessionId)
    else void refresh(chat.sessionId)
    // The message goes back for editing, in front of what is being typed (the desktop does the same).
    pushOp("edit", q.text)
  } catch (e) {
    set({ notice: message(e) })
  }
}

// ---------------------------------------------------------------------------
// Mode and model
// ---------------------------------------------------------------------------

export async function pickMode(mode: PickedMode) {
  const chat = state.chat
  const planning = state.mode === "plan"
  set({ mode })
  persist()
  if (!chat) return
  if (!chat.sessionId) {
    // The new session starts with it.
    if (state.info) set({ info: { ...state.info, agent: mode === "plan" ? "plan" : planning ? "build" : state.info.agent } })
    return
  }
  try {
    if (mode === "plan") await invoke("select_agent", { directory: chat.directory, sessionId: chat.sessionId, agent: "plan" })
    else {
      await invoke("set_mode", { directory: chat.directory, sessionId: chat.sessionId, mode })
      if (planning) await invoke("select_agent", { directory: chat.directory, sessionId: chat.sessionId, agent: "build" })
    }
  } catch (e) {
    set({ notice: `That mode didn't apply to this session. ${message(e)}` })
  }
}

export async function pickModel(id: string, effort?: string | null) {
  const chat = state.chat
  const info = state.info
  if (!chat || !info) return
  const model = info.models.find((m) => m.id === id)
  if (!model) return
  // An effort of its own, else the one in use when the new model has it.
  const variant = effort !== undefined ? effort : info.variant && model.efforts.includes(info.variant) ? info.variant : null
  if (!chat.sessionId) {
    set({ info: { ...info, modelId: id, model: model.name, variant } })
    clearModelFailure()
    return persist()
  }
  try {
    const next = await invoke<Info>("select_model", { directory: chat.directory, sessionId: chat.sessionId, model: id, variant })
    set({ info: next })
    clearModelFailure()
  } catch (e) {
    set({ notice: message(e) })
  }
}

/** A model was picked: the banner that says the last one can't be used goes. */
function clearModelFailure() {
  const st = state.chat?.status
  if (st?.kind === "failed" && st.errorKind === "model") setChat({ status: { kind: "idle" } })
}

// ---------------------------------------------------------------------------
// Asks
// ---------------------------------------------------------------------------

function drop(match: (p: PendingRequest) => boolean) {
  set((s) => ({ asks: s.asks.filter((p) => !match(p)) }))
}

export async function replyPermission(p: Extract<PendingRequest, { type: "permission" }>, reply: PermissionReply) {
  drop((x) => x.type === "permission" && x.requestId === p.requestId)
  try {
    await invoke("reply_permission", { directory: p.directory, requestId: p.requestId, reply })
  } catch (e) {
    set((s) => ({ asks: [...s.asks, p], notice: message(e) }))
  }
}

export async function replyQuestion(q: Extract<PendingRequest, { type: "question" }>, answers: string[][] | null) {
  drop((x) => x.type === "question" && x.requestId === q.requestId)
  try {
    await invoke("reply_question", { directory: q.directory, requestId: q.requestId, answers })
  } catch (e) {
    set((s) => ({ asks: [...s.asks, q], notice: message(e) }))
  }
}

export async function replyForm(f: Extract<PendingRequest, { type: "form" }>, answer: FormAnswer) {
  drop((x) => x.type === "form" && x.formId === f.formId)
  try {
    await invoke("reply_form", { directory: f.directory, formId: f.formId, answer })
  } catch (e) {
    set((s) => ({ asks: [...s.asks, f], notice: message(e) }))
  }
}

export const setAccount = (account: Account) => set({ account })
export const dismissNotice = () => set({ notice: null })
export const addEditor = () => set((s) => ({ optIn: editorKey(s.editor) }))
export const dismissEditor = () => set((s) => ({ dismissed: editorKey(s.editor) }))

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Sessions of this window with a turn running (the open one, and any left running after another was opened). */
const busy = new Set<string>()
const ENDS = new Set(["done", "failed", "interrupted", "refused"])

function onEvent(e: CoreEvent) {
  const chat = state.chat
  if ("sessionId" in e) {
    if (e.type === "started") busy.add(e.sessionId)
    else if (ENDS.has(e.type) || e.type === "settled") busy.delete(e.sessionId)
    if (stopOnStart && stopOnStart.sessionId === e.sessionId) {
      const stop = stopOnStart
      if (e.type === "started") void stopNow(stop.directory, stop.sessionId)
      if (e.type === "started" || ENDS.has(e.type)) stopOnStart = null
    }
  }
  switch (e.type) {
    case "lagged":
      if (chat?.sessionId && sameFolder(chat.directory, e.directory)) void reconcile(chat.sessionId)
      void loadSessions()
      return
    case "usage": {
      // The windows are the account's, whichever session spent them.
      const { type: _, ...usage } = e
      set((s) => {
        const a = s.account
        if (!a || a.expired) return {}
        // The windows after the last model call, and the pack that paid it: shown before the account is read again.
        const packs = withPackUse(a.packs, usage.pack)
        const win = (w: typeof a.fiveHour, percent: number | null) => (w && percent !== null ? { ...w, percent } : w)
        return { account: { ...a, packs, fiveHour: win(a.fiveHour, usage.fiveHour), weekly: win(a.weekly, usage.weekly) } }
      })
      return
    }
    case "form":
      if (chat && sameFolder(chat.directory, e.directory)) set((s) => ({ asks: [...s.asks.filter((x) => !(x.type === "form" && x.formId === e.formId)), e] }))
      return
    case "formReplied":
      drop((x) => x.type === "form" && x.formId === e.formId)
      return
    case "created":
      // The first message's session exists before `prompt` answers.
      if (chat && chat.sessionId === null && creating && sameFolder(chat.directory, e.directory)) {
        adopt(e.sessionId)
        void reconcile(e.sessionId)
      } else void loadSessions()
      return
    case "notice":
      set({ notice: e.message })
      return
    case "trust":
    case "hooks":
      if (state.folder && sameFolder(state.folder, e.directory)) void loadTrust()
      return
  }
  if (!("sessionId" in e) || !chat) return
  const id = e.sessionId
  const root = "rootId" in e && e.rootId ? e.rootId : id
  if (id !== chat.sessionId && root !== chat.sessionId) {
    if (e.type === "title") set((s) => ({ sessions: s.sessions.map((r) => (r.id === id ? { ...r, title: e.title } : r)) }))
    else if (ENDS.has(e.type) || e.type === "settled") void loadSessions()
    return
  }
  const here = id === chat.sessionId
  switch (e.type) {
    case "started":
      set({ offline: false })
      // The turn began: its message went, nothing is left to put back.
      if (here && sent[id] !== undefined) {
        delete sent[id]
        persist()
      }
      if (here) setChat((c) => ({ status: c.status.kind === "working" ? c.status : { kind: "working", since: Date.now() }, stopping: false }))
      break
    case "text":
    case "reasoning":
      if (!here) break
      setChat((c) => {
        const key = `${e.messageId}:${e.ordinal}`
        const live = [...c.live]
        const at = live.findIndex((l) => l.key === key)
        if (at >= 0) live[at] = { ...live[at]!, text: live[at]!.text + e.text }
        else live.push({ key, kind: e.type, text: e.text })
        return { live, status: c.status.kind === "working" ? c.status : { kind: "working", since: Date.now() } }
      })
      break
    case "changed":
      if (!here) break
      // A reasoning block's end is a `changed`: its live entry only says "Thinking" while it streams.
      if (chat.live.some((l) => l.kind === "reasoning")) setChat((c) => ({ live: c.live.filter((l) => l.kind !== "reasoning") }))
      refreshSoon(id)
      break
    case "retrying":
      if (here) setChat({ status: { kind: "retrying", attempt: e.attempt, error: e.error } })
      break
    case "permission":
    case "question":
      set((s) => ({ asks: [...s.asks.filter((x) => !(x.type === e.type && x.requestId === e.requestId)), e] }))
      break
    case "permissionReplied":
      drop((x) => x.type === "permission" && x.requestId === e.requestId)
      break
    case "questionReplied":
      drop((x) => x.type === "question" && x.requestId === e.requestId)
      break
    case "title":
      if (here) setChat({ title: e.title })
      set((s) => ({ sessions: s.sessions.map((r) => (r.id === id ? { ...r, title: e.title } : r)) }))
      break
    case "done":
    case "failed":
    case "interrupted": {
      // A subagent's turn ends its own asks; the conversation goes on.
      if (!here) {
        drop((x) => x.type !== "form" && x.sessionId === id)
        break
      }
      // Its asks end with it.
      drop((x) => x.type !== "form" && (x.sessionId === id || x.rootId === id))
      if (e.type === "failed" && e.unsent) pushOp("restore", sent[id] ?? "")
      setChat({
        live: [],
        stopping: false,
        status: e.type === "done" ? { kind: "idle" } : e.type === "failed" ? { kind: "failed", error: e.error, errorKind: e.kind, unsent: e.type === "failed" && e.unsent === true } : { kind: "stopped" },
      })
      if (e.type === "failed" && e.kind === "auth") void boot()
      void refresh(id)
      void loadSessions()
      void loadAccount()
      break
    }
    case "refused":
      if (!here) break
      pushOp("restore", sent[id] ?? "")
      setChat({ live: [], stopping: false, status: { kind: "failed", error: e.error, errorKind: e.kind } })
      void refresh(id)
      break
    case "settled":
      if (!here) break
      setChat((c) => ({ live: [], stopping: false, status: c.status.kind === "failed" ? c.status : { kind: "idle" } }))
      void refresh(id)
      void loadSessions()
      break
  }
}
