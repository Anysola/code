// The panel's one store: what the shared host says (sessions, a conversation, the asks waiting for an
// answer) and what the user is doing (draft, mode, menus). The shapes are the desktop's (`desktop/src/bridge.ts`);
// the logic is a small mirror of `desktop/src/store.ts` for one conversation in one folder.
import { useSyncExternalStore } from "react"

import type {
  Account,
  AccountLimits,
  AsideResult,
  Attachment,
  BackgroundCommand,
  Context,
  CoreEvent,
  ErrorKind,
  FormAnswer,
  Info,
  Item,
  MemoryFiles,
  MemoryScope,
  Mode,
  Opened,
  Palette,
  PendingRequest,
  PermissionReply,
  Queued,
  Revert,
  SendRequest,
  SessionRow,
  Todo,
  TrustItem,
  TrustKind,
  View,
} from "../../../desktop/src/bridge"
import { samePath } from "../../extension/src/paths.ts"
import { atFullLimit, waitsForPlan, withLimits } from "../../../desktop/src/tokens"
import { mentionOf, type DraftKind } from "./logic"
import { confirm, hello, invoke, onAuthChanged, onContext, onCore, onDraftImages, onFocus, onHostState, onMention, onNav, onSessions, onSettings, onWindowFocused, openUrl, rememberImages, saveState, savedState, type EditorContext, type HostState, type Nav, type Settings } from "./host"

export type PickedMode = Mode | "plan"

export type Status =
  | { kind: "idle" }
  | { kind: "working"; since: number }
  | { kind: "retrying"; attempt: number; error: string }
  | {
      kind: "failed"
      error: string
      errorKind?: ErrorKind
      /** The message never started and came back to the box. */
      unsent?: boolean
      /** Sending the last stored message again can help: only a turn that failed on its own (a `failed` event). Absent: no. */
      retry?: boolean
    }
  | { kind: "stopped"; /** Why the turn stopped, when it was not the user: the session's budget, or a declined prompt. */ reason?: "budget" | "declined" }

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
  /** From the session's `View`: how full the context is, the agent's task list, a staged rewind, background commands. */
  context: Context | null
  todos: Todo[]
  revert: Revert | null
  background: BackgroundCommand[]
}

/** A `/btw` side question and its answer (not part of the conversation). */
export type Aside = { n: number; question: string; state: "loading" | "done" | "error"; text: string | null; error: string | null }

/** Something that arrives for the message box. The box is the one writer of its text: these are applied by it, in order,
 * when it is on the page (an operation that arrives while it is not waits for it). */
export type DraftOp = { id: number; kind: DraftKind; text: string }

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
  /** Images that go with the next message (pasted, dropped or picked). */
  images: Attachment[]
  /** The open session's `/btw` side question. */
  aside: Aside | null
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
  images: [],
  aside: null,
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
  context: null,
  todos: [],
  revert: null,
  background: [],
})

/** What a session's `View` brings to the chat besides its rows. */
const viewPatch = (view: View): Partial<Chat> => ({
  items: view.items,
  queued: view.queued ?? [],
  context: view.context ?? null,
  todos: view.todos ?? [],
  revert: view.revert ?? null,
  background: view.background ?? [],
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
  // The images of the draft, kept by the extension while the page was hidden (they are too big for the page's state).
  onDraftImages((images) => {
    // Kept for a page that was hidden: added to any pasted since this page loaded, not over them.
    const have = new Set(state.images.map((a) => a.data))
    set({ images: [...images.filter((a) => !have.has(a.data)), ...state.images].slice(0, IMAGE_COUNT) })
  })
  onFocus(wantFocus)
  onWindowFocused(() => void rereadPlan())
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
  set({ auth, authNote: note, chat: null, sessions: [], asks: [], account: null, trust: [], page: "chat", info: null, unsent: null, aside: null })
  setImages([])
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

/** Raised when the person changes the account here: a read that began before must not put the old answer back. */
let accountChanges = 0

export async function loadAccount() {
  const asOf = accountChanges
  try {
    const account = await invoke<Account>("account")
    if (asOf !== accountChanges) return
    set({ account, offline: false })
  } catch {
    // The hint is optional; the banner says the service is out of reach.
    set({ offline: true })
  }
}

let planReading = false

/** Back from the browser, where a plan or credits may have been bought: the account is read again while it is what stops Code. */
async function rereadPlan() {
  if (state.auth !== "in" || planReading) return
  const signed = () => (state.account && !state.account.expired ? state.account : null)
  const refused = () => state.chat?.status.kind === "failed" && state.chat.status.errorKind === "access"
  // So is a full limit: credits bought or a cap raised on the web open the box again.
  if (!waitsForPlan(signed(), refused()) && !atFullLimit(signed())) return
  planReading = true
  try {
    await loadAccount()
  } finally {
    planReading = false
  }
  // The refusal was the old account's: its banner goes once the plan is there.
  if (!state.offline && refused() && signed() && !waitsForPlan(signed(), false)) setChat({ status: { kind: "idle" } })
}

const FULL_READ_MS = 15_000
let fullRead: ReturnType<typeof setTimeout> | null = null

/** A window is full in the middle of a turn: whether credits pay, and what is left, is read now and then, not only at its end. */
function readWhileFull(usage: { fiveHour: number | null; weekly: number | null }) {
  if (fullRead || Math.max(usage.fiveHour ?? 0, usage.weekly ?? 0) < 100) return
  void loadAccount()
  fullRead = setTimeout(() => (fullRead = null), FULL_READ_MS)
}

/** Turns going on with credits on or off. Throws the reason it wasn't saved, after reading what the server holds. */
export async function chooseCredits(on: boolean) {
  try {
    const limits = await invoke<AccountLimits>("limits_credits", { on })
    accountChanges++
    set((s) => ({ account: withLimits(s.account, limits) }))
  } catch (e) {
    // A lost answer may still have been saved.
    void loadAccount()
    throw e
  }
}

/** The offline banner's Retry: reads the account again, and sends again a message whose turn failed for it. */
export async function retryConnection() {
  await loadAccount()
  const chat = state.chat
  // The service answers again: the banner goes, whether or not there is a message to send again.
  if (!state.offline && chat?.status.kind === "failed" && chat.status.errorKind === "offline") setChat({ status: { kind: "idle" } })
  // Only a turn that failed on its own: a refused or never stored message would send the one before it again.
  if (state.offline || !chat?.sessionId || chat.status.kind !== "failed" || chat.status.errorKind !== "offline" || chat.status.unsent || chat.status.retry !== true) return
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
    setChat({ status: { kind: "failed", error: message(e), retry: false } }, sessionId)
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
  const running = busy.size > 0 || (chat && (chat.status.kind === "working" || chat.status.kind === "retrying" || chat.creating))
  if (!expired && running) {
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
      ...viewPatch(o.view),
      loading: false,
      status: busy_ ? (c.status.kind === "working" ? c.status : { kind: "working", since: Date.now() }) : c.status.kind === "failed" ? c.status : trailingError(o.view.items) ?? { kind: "idle" },
    }),
    o.session.id
  )
  set({ info: o.info, asks: o.pending })
}

export async function openSession(row: SessionRow) {
  const directory = row.directory
  closeAside()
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
  closeAside()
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
    if (!(view.queued ?? []).length) queuedImages.delete(sessionId)
    setChat(
      (c) => ({
        ...viewPatch(view),
        // Only the same message's stored text ends its streaming: another turn may say the same words.
        live: c.live.filter((l) => {
          const message = l.key.slice(0, l.key.lastIndexOf(":") + 1)
          // A thinking block that has sent no summary yet stays until its end (a `changed`).
          return l.text === "" || !view.items.some((i) => "text" in i && i.text === l.text && i.id.startsWith(message))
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
    // A thinking entry may have no text yet: only the block's end (a `changed`) takes it away.
    setChat((c) => ({ live: c.live.filter((l) => l.kind === "reasoning" || !o.view.items.some((i) => "text" in i && i.text === l.text)) }), sessionId)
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

/** `/memory` and `/btw` are the panel's own: never sent to the model as a message. */
export const OWN_COMMAND = /^\/(memory|btw)(\s|$)/
export const OWN_COMMAND_SAID = "/memory and /btw lines aren't sent as messages. Type the note or question after them."

/** The largest image the core takes (its own check is on the base64 text, `crates/core/src/media.rs`). */
export const IMAGE_MAX = 5 * 1024 * 1024
export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
/** At most this many images go with one message. */
export const IMAGE_COUNT = 10

/** The draft's images; the extension keeps a copy for when this page is hidden and loaded again. */
export function setImages(images: Attachment[]) {
  set({ images })
  rememberImages(images)
}
/** Adds images to the draft; what can't go (not an image the model takes, too big, too many) is named in a notice. */
export function addImages(more: Attachment[]) {
  const ok: Attachment[] = []
  const refused: string[] = []
  for (const a of more) {
    if (!IMAGE_TYPES.has(a.mime)) refused.push(`${a.name || "That file"} isn't a PNG, JPEG, GIF or WebP image.`)
    else if (a.data.length > Math.ceil(IMAGE_MAX / 3) * 4) refused.push(`${a.name || "That image"} is over 5 MB.`)
    else if (state.images.length + ok.length >= IMAGE_COUNT) refused.push(`At most ${IMAGE_COUNT} images go with one message.`)
    else ok.push(a)
  }
  if (ok.length) setImages([...state.images, ...ok])
  if (refused.length) set({ notice: [...new Set(refused)].join(" ") })
}
export const removeImage = (index: number) => setImages(state.images.filter((_, i) => i !== index))

/** The images of the last message sent per session, so a message that never started gets them back too. */
const sentImages = new Map<string, Attachment[]>()
/** Images of a message that did not go come back to the draft (after any the user added since). */
function restoreImages(images: Attachment[] | undefined) {
  if (!images?.length) return
  const have = new Set(state.images.map((a) => a.data))
  const all = [...images.filter((a) => !have.has(a.data)), ...state.images]
  if (all.length > IMAGE_COUNT) set({ notice: `${all.length - IMAGE_COUNT} of the images that came back didn't fit: at most ${IMAGE_COUNT} go with one message.` })
  setImages(all.slice(0, IMAGE_COUNT))
}

/** What a turn started with, per session, until it ends: given back if the core turns it away after it started. */
const starting = new Map<string, { text: string; images: Attachment[] }>()
function dropStarting(id: string) {
  starting.delete(id)
}
/** A message that did not go comes back to the box (text and images). True when there was something to give back. */
function giveBack(id: string): boolean {
  const kept = starting.get(id) ?? (sent[id] !== undefined || sentImages.has(id) ? { text: sent[id] ?? "", images: sentImages.get(id) ?? [] } : null)
  starting.delete(id)
  delete sent[id]
  sentImages.delete(id)
  persist()
  if (!kept) return false
  pushOp("restore", kept.text)
  restoreImages(kept.images)
  return !!kept.text || kept.images.length > 0
}

/** Images of messages that wait in a session's queue (the host keeps only their count), so Edit gives them back. */
const queuedImages = new Map<string, { text: string; images: Attachment[] }[]>()
function takeQueuedImages(sessionId: string, q: Queued): Attachment[] {
  const list = queuedImages.get(sessionId)
  if (!list || !q.images) return []
  const at = list.findIndex((x) => x.images.length === q.images && (x.text === q.text || q.text.endsWith(x.text)))
  if (at < 0) return []
  const [hit] = list.splice(at, 1)
  if (!list.length) queuedImages.delete(sessionId)
  return hit!.images
}

/** True when the message went (or was handed to the host); false when it was not taken and its text stays in the box.
 * The draft's images go with it (`state.images`): they leave the draft when the message is handed over. */
export async function send(text: string, withEditor: boolean, files?: Attachment[]): Promise<boolean> {
  const chat = state.chat
  // `files`: what goes instead of the draft's images ("Build this plan" sends none and leaves the draft as it is).
  const draft = files === undefined
  const images = files ?? state.images
  if (!chat || (!text.trim() && images.length === 0)) return false
  if (OWN_COMMAND.test(text.trimStart())) {
    pushOp("restore", text)
    set({ notice: images.length ? "/memory and /btw lines can't take images." : OWN_COMMAND_SAID })
    return false
  }
  const first = chat.sessionId === null
  // A second message while the first is making its session has nowhere to go yet: it stays in the box.
  if (first && creating) {
    pushOp("restore", text)
    return false
  }
  const command = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  const known = command && state.palette?.commands.some((c) => c.name === command[1])
  // A command takes no images: nothing is dropped without saying so.
  if (known && images.length > 0) {
    pushOp("restore", text)
    set({ notice: `/${command![1]} doesn't take images. Remove them, or send them in another message.` })
    return false
  }
  const mention = withEditor ? editorMention(state.editor) : null
  const full = mention ? `${mention}\n\n${text}` : text
  rememberSent(chat.sessionId ?? NEW, text)
  if (rewound?.sessionId === chat.sessionId) rewound = null
  sentImages.set(chat.sessionId ?? NEW, images)
  if (draft && images.length) setImages([])
  if (first) {
    creating = true
    stopAfterCreate = false
    setChat({ creating: true })
  }
  const running = chat.status.kind === "working" || chat.status.kind === "retrying"
  // A message sent into a running turn waits in its queue: the status stays as it is.
  if (!running) setChat({ status: { kind: "working", since: Date.now() } })
  if (running && chat.sessionId && images.length) queuedImages.set(chat.sessionId, [...(queuedImages.get(chat.sessionId) ?? []), { text: full, images }])
  const editorSent = withEditor ? editorKey(state.editor) : null
  const info = state.info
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
    files: images,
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
    if (draft) restoreImages(images)
    if (running && chat.sessionId && images.length) takeQueuedImages(chat.sessionId, { id: "", text: full, images: images.length, delivery: "queue" })
    // `failed.kind` is only known from an event; the text of an unreachable service says it as well.
    setChat(running ? { stopping: false } : { stopping: false, status: { kind: "failed", error: message(e), retry: false } })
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
  if (sentImages.has(NEW)) {
    sentImages.set(sessionId, sentImages.get(NEW)!)
    sentImages.delete(NEW)
  }
  persist()
  void loadSessions()
  // A Stop pressed meanwhile waits for `prompt` to answer: the turn is only registered then (see `send`).
}

export async function compact() {
  const chat = state.chat
  if (!chat?.sessionId) return set({ notice: "There's nothing to compact yet." })
  // The core refuses it, and the refusal would show in place of the turn that goes on.
  if (chat.status.kind === "working" || chat.status.kind === "retrying") return set({ notice: "Wait for the current turn to end, or stop it, before compacting." })
  setChat({ status: { kind: "working", since: Date.now() } })
  try {
    await invoke("compact", { directory: chat.directory, sessionId: chat.sessionId })
  } catch (e) {
    setChat({ status: { kind: "failed", error: message(e), retry: false } })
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
    // The message goes back for editing, in front of what is being typed (the desktop does the same), with its images.
    if (state.chat?.sessionId === chat.sessionId) {
      pushOp("edit", q.text)
      restoreImages(takeQueuedImages(chat.sessionId, q))
    } else set({ notice: "That queued message was taken out, but another session is open now, so it didn't go into this box." })
  } catch (e) {
    set({ notice: message(e) })
  }
}

/** Remove: the queued message is dropped (its text does not come back). */
export async function removeQueued(q: Queued) {
  const chat = state.chat
  if (!chat?.sessionId) return
  try {
    const view = await invoke<View | null>("queue_cancel", { directory: chat.directory, sessionId: chat.sessionId, id: q.id })
    if (view) setChat({ queued: view.queued ?? [] }, chat.sessionId)
    else void refresh(chat.sessionId)
    takeQueuedImages(chat.sessionId, q)
  } catch (e) {
    set({ notice: message(e) })
  }
}

/** Send now: the queued message joins the running turn at its next step. */
export async function queueSteer(q: Queued) {
  const chat = state.chat
  if (!chat?.sessionId) return
  try {
    const view = await invoke<View>("queue_steer", { directory: chat.directory, sessionId: chat.sessionId, id: q.id })
    setChat({ queued: view.queued ?? [] }, chat.sessionId)
  } catch (e) {
    set({ notice: message(e) })
    void refresh(chat.sessionId)
  }
}

/** After a stop or a failure what waits in the queue does not run by itself: Send (all) runs it. */
export async function queueSend() {
  const chat = state.chat
  if (!chat?.sessionId) return
  const sessionId = chat.sessionId
  setChat({ status: { kind: "working", since: Date.now() }, stopping: false }, sessionId)
  try {
    await invoke("queue_send", { directory: chat.directory, sessionId, mode: state.mode === "plan" ? "edits" : state.mode })
    void refresh(sessionId)
  } catch (e) {
    setChat({ status: { kind: "failed", error: message(e), retry: false } }, sessionId)
  }
}

/** The text a rewind put in the message box, so Redo can take it out again (when the user left it as it was). */
let rewound: { sessionId: string; text: string } | null = null
export const rewoundText = () => rewound

/** Rewinds to before a message: its turns are hidden, the files they changed are put back, and its text comes back to
 * the message box (in front of what is typed there). Redo undoes it until the next message is sent. */
export async function rewind(messageId: string) {
  const chat = state.chat
  if (!chat?.sessionId) return
  const sessionId = chat.sessionId
  try {
    const { text, view, filesKept } = await invoke<{ text: string; view: View; filesKept: boolean; crossesApply: boolean }>("revert", { directory: chat.directory, sessionId, messageId })
    // The rewind's own view wins over a read that raced it (a turn it stopped ends meanwhile); one more read follows.
    ++reads
    setChat({ ...viewPatch(view), live: [], status: { kind: "idle" } }, sessionId)
    void refresh(sessionId)
    if (state.chat?.sessionId === sessionId) {
      rewound = text ? { sessionId, text } : null
      if (text) pushOp("edit", text)
    } else if (text) set({ notice: "Rewound. Its message didn't go into this box because another session is open now." })
    if (filesKept) set({ notice: "This folder isn't a Git repository, so the files those turns changed stay as they are." })
  } catch (e) {
    set({ notice: message(e) })
  }
}

/** Rewinds the last turn (`/undo`). */
export async function undo() {
  const last = lastUser(state.chat)
  if (!last) return set({ notice: "Nothing to undo." })
  await rewind(last.id)
}

/** Brings the rewound turns and their files back. The message box drops the rewound text only if it is still there as it
 * was put (the box applies that: see `takeRewound`). */
export async function redo() {
  const chat = state.chat
  if (!chat?.sessionId || !chat.revert) return
  const sessionId = chat.sessionId
  try {
    const view = await invoke<View>("unrevert", { directory: chat.directory, sessionId })
    ++reads
    setChat(viewPatch(view), sessionId)
    void refresh(sessionId)
    if (rewound?.sessionId === sessionId && state.chat?.sessionId === sessionId) pushOp("unrewind", rewound.text)
    rewound = null
  } catch (e) {
    set({ notice: message(e) })
  }
}

const lastUser = (chat: Chat | null) => {
  const items = chat?.items ?? []
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.kind === "user") return it
  }
  return null
}

/** Sends a message again from where it was: with new text (edit), or as it was when `text` is null (retry). The turns
 * after it are replaced. */
export async function resendMessage(messageId: string, text: string | null) {
  const chat = state.chat
  if (!chat?.sessionId) return
  const stored = chat.items.find((i) => i.id === messageId && i.kind === "user")
  const sending = text ?? (stored?.kind === "user" ? stored.text : "")
  if (OWN_COMMAND.test(sending.trimStart())) return set({ notice: OWN_COMMAND_SAID })
  const sessionId = chat.sessionId
  rewound = null
  setChat({ status: { kind: "working", since: Date.now() }, live: [], revert: null, stopping: false }, sessionId)
  try {
    await invoke("resend", { directory: chat.directory, sessionId, messageId, text, mode: state.mode === "plan" ? "edits" : state.mode })
    void refresh(sessionId)
  } catch (e) {
    setChat({ status: { kind: "failed", error: message(e), retry: false } }, sessionId)
  }
}

/** What the core says a retry won't fix (the desktop's set). */
const NO_RETRY = new Set<ErrorKind>(["limit", "auth", "access", "model", "elsewhere", "declined"])

/** Whether "Try again" can help after the last turn: only a turn that failed on its own, never one that is running, a
 * message the core refused or never stored (that would send the message before it again), or what a retry won't fix. */
export function canRetry(chat: Chat | null): boolean {
  if (!chat?.sessionId) return false
  if (chat.status.kind === "working" || chat.status.kind === "retrying" || chat.creating) return false
  const last = lastUser(chat)
  if (!last || last.declined) return false
  const tail = chat.items[chat.items.length - 1]
  if (tail?.kind === "note" && tail.failed && tail.errorKind === "declined") return false
  if (chat.status.kind === "failed") return chat.status.retry === true
  // A session opened after a failed turn: its last row says.
  return tail?.kind === "error" && tail.retry !== false && !(tail.errorKind && NO_RETRY.has(tail.errorKind))
}

/** "Try again": sends the last message again (`/retry`). */
export async function retry() {
  const chat = state.chat
  if (!canRetry(chat)) return set({ notice: "Sending again won't help with this one." })
  await resendMessage(lastUser(chat)!.id, null)
}

/** `/build`: the session's agent becomes Build. Leaving Plan, the picker goes back to the mode used before it; otherwise
 * the mode stays (Ask stays Ask). False when the session kept the agent it had. */
export async function chooseBuild(): Promise<boolean> {
  if (state.mode === "plan") return pickMode(beforePlan ?? (state.settings.defaultMode === "plan" ? "edits" : state.settings.defaultMode))
  const chat = state.chat
  if (!chat?.sessionId) {
    if (state.info) set({ info: { ...state.info, agent: "build" } })
    return true
  }
  try {
    await invoke("select_agent", { directory: chat.directory, sessionId: chat.sessionId, agent: "build" })
    return true
  } catch (e) {
    set({ notice: message(e) })
    return false
  }
}

/** Plan approved: the session switches to Build and carries the plan out (without the draft's images). */
export async function buildPlan() {
  const chat = state.chat
  if (!chat?.sessionId) return
  // Still in Plan: the go-ahead would only be planned again.
  if (!(await chooseBuild())) return
  if (state.chat?.sessionId === chat.sessionId) await send("Go ahead with the plan.", false, [])
}

/** A sent message's images, as data URLs (read when they are shown). */
export async function messageImages(messageId: string): Promise<string[]> {
  const chat = state.chat
  if (!chat?.sessionId) return []
  try {
    return await invoke<string[]>("message_images", { directory: chat.directory, sessionId: chat.sessionId, messageId })
  } catch {
    return []
  }
}

/** Stops a command the agent left running in the background. */
export async function stopBackground(id: string) {
  const chat = state.chat
  if (!chat?.sessionId) return
  try {
    await invoke<boolean>("background_stop", { directory: chat.directory, id })
  } catch (e) {
    set({ notice: message(e) })
  }
  void refresh(chat.sessionId)
}

/** Saves the open session to a file the user picks (VS Code's save dialog). */
export async function exportSession() {
  const chat = state.chat
  if (!chat?.sessionId) return set({ notice: "There's nothing to export yet." })
  try {
    const path = await invoke<string | null>("export_session", { directory: chat.directory, sessionId: chat.sessionId })
    if (path) set({ notice: `Exported to ${path}` })
  } catch (e) {
    set({ notice: plainLine(message(e), 300) })
  }
}

/** Imports a session export into this folder (VS Code's open dialog), then opens it. */
export async function importSession() {
  const directory = state.chat?.directory ?? state.sessions[0]?.directory ?? state.folder
  if (!directory) return
  try {
    const row = await invoke<SessionRow | null>("import_session", { directory })
    if (!row) return
    await loadSessions()
    await openSession(state.sessions.find((r) => r.id === row.id) ?? row)
  } catch (e) {
    // The refusal may quote what the file holds: one bounded line.
    set({ notice: plainLine(message(e), 300) })
  }
}

/** `text` as one bounded line: controls, bidirectional and zero-width characters out. */
function plainLine(text: string, max: number) {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

let asides = 0
/** `/btw`: a side question to the open session; the answer is not part of the conversation. It replaces one shown. */
export async function askAside(question: string) {
  const chat = state.chat
  const q = question.trim()
  if (!q) return
  if (!chat?.sessionId) return set({ notice: "Side questions are about a conversation: send a message first." })
  const n = ++asides
  const sessionId = chat.sessionId
  set({ aside: { n, question: q, state: "loading", text: null, error: null } })
  let result: AsideResult
  try {
    result = await invoke<AsideResult>("aside", { directory: chat.directory, sessionId, question: q })
  } catch (e) {
    result = { error: { kind: "other", message: message(e) } }
  }
  if (state.aside?.n !== n || state.chat?.sessionId !== sessionId) return
  if ("text" in result) set({ aside: { n, question: q, state: "done", text: result.text, error: null } })
  else if (result.error.kind === "cancelled") set({ aside: null })
  else set({ aside: { n, question: q, state: "error", text: null, error: result.error.message } })
}

/** Closes the side question; one still loading is cancelled. */
export function closeAside() {
  const aside = state.aside
  const chat = state.chat
  if (!aside) return
  set({ aside: null })
  if (aside.state === "loading" && chat?.sessionId) void invoke("aside_cancel", { directory: chat.directory, sessionId: chat.sessionId }).catch(() => undefined)
}

/** Where `/memory` notes go: the folder's AGENTS.md and the personal one (absolute paths; either may not exist yet). */
export async function memoryFiles(): Promise<MemoryFiles | null> {
  const chat = state.chat
  if (!chat) return null
  try {
    return await invoke<MemoryFiles>("memory_files", { directory: chat.directory, sessionId: chat.sessionId })
  } catch (e) {
    set({ notice: message(e) })
    return null
  }
}

/** `/memory`: adds a line to the project's or the personal AGENTS.md; the notice names the file. False when it failed. */
export async function addMemory(scope: MemoryScope, text: string): Promise<boolean> {
  const chat = state.chat
  if (!chat || !text.trim()) return false
  try {
    const { path } = await invoke<{ path: string }>("add_memory", { directory: chat.directory, sessionId: chat.sessionId, scope, text: text.trim() })
    set({ notice: `Added to ${path.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|[A-Z]:\\Users\\[^\\]+)/i, "~")}` })
    return true
  } catch (e) {
    set({ notice: message(e) })
    return false
  }
}

// ---------------------------------------------------------------------------
// Mode and model
// ---------------------------------------------------------------------------

/** The mode in use before Plan was picked, to go back to when Plan ends. */
let beforePlan: Mode | null = null

/** False when it didn't apply to the open session. */
export async function pickMode(mode: PickedMode): Promise<boolean> {
  const chat = state.chat
  const before = state.mode
  const planning = before === "plan"
  if (mode === "plan" && !planning) beforePlan = state.mode as Mode
  set({ mode })
  persist()
  if (!chat) return true
  if (!chat.sessionId) {
    // The new session starts with it.
    if (state.info) set({ info: { ...state.info, agent: mode === "plan" ? "plan" : planning ? "build" : state.info.agent } })
    return true
  }
  try {
    if (mode === "plan") await invoke("select_agent", { directory: chat.directory, sessionId: chat.sessionId, agent: "plan" })
    else {
      await invoke("set_mode", { directory: chat.directory, sessionId: chat.sessionId, mode })
      if (planning) await invoke("select_agent", { directory: chat.directory, sessionId: chat.sessionId, agent: "build" })
    }
    return true
  } catch (e) {
    // Into or out of Plan: the session kept its agent, so the picker shows that one again.
    if ((mode === "plan" || planning) && state.mode === mode && state.chat?.sessionId === chat.sessionId) {
      set({ mode: before })
      persist()
    }
    set({ notice: `That mode didn't apply to this session. ${message(e)}` })
    return false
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

export function setAccount(account: Account) {
  accountChanges++
  set({ account })
}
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
    // A turn began with what was sent last (in any session of this page): kept aside until the turn ends, since a hook
    // or a missing route can still turn it away (`failed` with `unsent`) after it started.
    if (e.type === "started" && (sent[e.sessionId] !== undefined || sentImages.has(e.sessionId))) {
      starting.set(e.sessionId, { text: sent[e.sessionId] ?? "", images: sentImages.get(e.sessionId) ?? [] })
      delete sent[e.sessionId]
      sentImages.delete(e.sessionId)
      persist()
    }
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
        // The windows after the last model call: shown before the account is read again.
        const win = (w: typeof a.fiveHour, percent: number | null) => (w && percent !== null ? { ...w, percent } : w)
        return { account: { ...a, fiveHour: win(a.fiveHour, usage.fiveHour), weekly: win(a.weekly, usage.weekly) } }
      })
      readWhileFull(usage)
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
    // A message to a session that is not open any more did not go: it comes back here, and the notice says whose it was.
    if (e.type === "refused" || (e.type === "failed" && e.unsent)) {
      if (giveBack(id)) {
        const title = state.sessions.find((r) => r.id === id)?.title
        set({ notice: `Your message${title ? ` to "${title}"` : ""} wasn't sent: ${e.error} It's back in the message box.` })
      }
    } else if (ENDS.has(e.type) || e.type === "settled") dropStarting(id)
    if (e.type === "title") set((s) => ({ sessions: s.sessions.map((r) => (r.id === id ? { ...r, title: e.title } : r)) }))
    if (ENDS.has(e.type) || e.type === "settled") void loadSessions()
    return
  }
  const here = id === chat.sessionId
  switch (e.type) {
    case "started":
      set({ offline: false })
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
      if (e.type === "failed" && e.unsent) giveBack(id)
      setChat({
        live: [],
        stopping: false,
        status:
          e.type === "done"
            ? { kind: "idle" }
            : e.type === "failed"
              ? { kind: "failed", error: e.error, errorKind: e.kind, unsent: e.unsent === true, retry: !e.unsent && !(e.kind && NO_RETRY.has(e.kind)) }
              : { kind: "stopped", ...(e.reason !== "user" ? { reason: e.reason } : {}) },
      })
      if (e.type === "failed" && e.kind === "auth") void boot()
      if (e.type !== "failed" || !e.unsent) dropStarting(id)
      void refresh(id)
      void loadSessions()
      void loadAccount()
      break
    }
    case "refused":
      if (!here) break
      giveBack(id)
      setChat({ live: [], stopping: false, status: { kind: "failed", error: e.error, errorKind: e.kind, retry: false } })
      void refresh(id)
      break
    case "settled":
      if (!here) break
      dropStarting(id)
      setChat((c) => ({ live: [], stopping: false, status: c.status.kind === "failed" ? c.status : { kind: "idle" } }))
      void refresh(id)
      void loadSessions()
      break
  }
}
