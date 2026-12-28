/**
 * The window's own state around the conversation: the sidebar folded away, the shortcuts sheet,
 * the palette, Review, the budget editor, fork notes put away, the editors found on this
 * computer, the "updated" notice, and deletes that wait behind an Undo.
 */
import { useSyncExternalStore } from "react"

import type { Editor, SessionRow } from "./bridge"
import { getPrefs } from "./prefs"
import { onBeforeClose } from "./ui"
import { closeSession, currentBridge, deleteSessions, openNow, openSession, unappliedOf } from "./store"

type Chrome = {
  /** The sidebar folded away (remembered). */
  sidebarHidden: boolean
  shortcuts: boolean
  /** The palette (Ctrl K): sessions and commands. */
  palette: boolean
  /** What the palette lists: sessions and commands, or the open session's messages (Ctrl G). */
  paletteMode: "all" | "messages"
  /**
   * A move the open conversation makes: to a user message by id (it scrolls there and lights it
   * briefly), or to the previous or next one from where the reader is. `n` makes each new.
   */
  jump: { to: string | "previous" | "next"; n: number } | null
  reviewing: boolean
  /** What Review opens with for a worktree session (the palette's Apply and Discard); null: the list. */
  reviewAction: "apply" | null
  /** Embedded terminal drawer open at the bottom of the session. */
  terminalOpen: boolean
  /** Live local preview panel open beside the conversation. */
  previewOpen: boolean
  /** Active localhost URL shown in the preview panel. */
  previewUrl: string | null
  /** True while dragging a split resize handle so iframes don't swallow mouse events. */
  resizing: boolean
  /** The open worktree session's discard confirm. */
  discarding: boolean
  /** The open session's budget editor, under the header's budget. */
  budgeting: boolean
  /** Forks whose "Branched from" note was put away (remembered). */
  forkNotes: Set<string>
  /** Sessions deleted from the window but not yet from the computer. */
  deleting: { ids: Set<string>; rows: SessionRow[]; wasOpen: string | null } | null
  /** Sessions no list shows: those behind an Undo, and those being deleted now. */
  hidden: Set<string>
  /** A delete held for a confirm: some of its worktree sessions have changes not applied. */
  deleteAsk: DeleteAsk | null
  /** The editors found, the preferred first; null until read. */
  editors: Editor[] | null
  /** Set once after the app restarted on a newer version. */
  updated: string | null
  /** A short confirmation ("Path copied") that goes by itself. */
  flash: { text: string; n: number } | null
}

const HIDDEN_KEY = "anysola.sidebarHidden"
/** Deletes behind an Undo, written down the moment they start: a window that goes before their
 * time (Alt F4, a crash, the updater's restart) carries them out at the next start. */
const DELETES_KEY = "anysola.pendingDeletes"
const VERSION_KEY = "anysola.version"
const FORK_NOTES_KEY = "anysola.forkNotesDismissed"
/** Fork notes remembered as put away; the oldest go first. */
const FORK_NOTES_KEPT = 300

function readHidden() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === "1"
  } catch {
    return false
  }
}

function readForkNotes(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(FORK_NOTES_KEY) ?? "[]")
    return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : [])
  } catch {
    return new Set()
  }
}

function paletteParam() {
  return typeof location === "undefined" ? null : new URLSearchParams(location.search).get("palette")
}

let chrome: Chrome = {
  sidebarHidden: readHidden(),
  shortcuts: false,
  // `?palette=messages` outside Tauri, for screenshots.
  palette: paletteParam() === "messages",
  paletteMode: paletteParam() === "messages" ? "messages" : "all",
  jump: null,
  reviewing: false,
  reviewAction: null,
  terminalOpen: false,
  previewOpen: false,
  previewUrl: null,
  resizing: false,
  discarding: false,
  budgeting: false,
  forkNotes: readForkNotes(),
  deleting: null,
  hidden: new Set(),
  deleteAsk: null,
  editors: null,
  updated: null,
  flash: null,
}

const listeners = new Set<() => void>()

function set(patch: Partial<Chrome>) {
  chrome = { ...chrome, ...patch }
  listeners.forEach((l) => l())
}

export function useChrome<T>(select: (c: Chrome) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => select(chrome)
  )
}

export function toggleSidebar(show?: boolean) {
  const hidden = show === undefined ? !chrome.sidebarHidden : !show
  try {
    localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0")
  } catch {
    // Kept for this window only.
  }
  set({ sidebarHidden: hidden })
}

export function showShortcuts(on = !chrome.shortcuts) {
  set({ shortcuts: on })
}

let flashes = 0

export function flash(text: string) {
  const n = ++flashes
  set({ flash: { text, n } })
  setTimeout(() => chrome.flash?.n === n && set({ flash: null }), 2500)
}

export function setReviewing(on: boolean, action: Chrome["reviewAction"] = null) {
  if (chrome.reviewing !== on || chrome.reviewAction !== action) set({ reviewing: on, reviewAction: on ? action : null })
}

export function setTerminalOpen(on: boolean) {
  if (chrome.terminalOpen !== on) set({ terminalOpen: on })
}

export function toggleTerminal() {
  set({ terminalOpen: !chrome.terminalOpen })
}

export function setPreviewOpen(on: boolean) {
  if (chrome.previewOpen !== on) set({ previewOpen: on })
}

export function togglePreview() {
  set({ previewOpen: !chrome.previewOpen })
}

export function setPreviewUrl(url: string | null) {
  if (chrome.previewUrl !== url) set({ previewUrl: url })
}

export function setResizing(on: boolean) {
  if (chrome.resizing !== on) set({ resizing: on })
}

export function askDiscard(on: boolean) {
  if (chrome.discarding !== on) set({ discarding: on })
}

export function showPalette(on: boolean, mode: Chrome["paletteMode"] = "all") {
  if (chrome.palette !== on || (on && chrome.paletteMode !== mode)) set({ palette: on, ...(on ? { paletteMode: mode } : {}) })
}

export function setPaletteMode(mode: Chrome["paletteMode"]) {
  if (chrome.paletteMode !== mode) set({ paletteMode: mode })
}

let jumps = 0

/** Scrolls the open conversation to a user message, or to the previous or next one. */
export function jumpTo(to: string | "previous" | "next") {
  set({ jump: { to, n: ++jumps } })
}

export function editBudget(on: boolean) {
  if (chrome.budgeting !== on) set({ budgeting: on })
}

/** Puts a fork's "Branched from" note away for good. */
export function dismissForkNote(sessionId: string) {
  const ids = [...chrome.forkNotes, sessionId].slice(-FORK_NOTES_KEPT)
  try {
    localStorage.setItem(FORK_NOTES_KEY, JSON.stringify(ids))
  } catch {
    // Kept for this window only.
  }
  set({ forkNotes: new Set(ids) })
}

// ---------------------------------------------------------------------------
// Delete with Undo
// ---------------------------------------------------------------------------

/** How long a delete waits for Undo. */
const UNDO_FOR = 8000

let timer: ReturnType<typeof setTimeout> | undefined

function storedDeletes(): SessionRow[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DELETES_KEY) ?? "[]")
    return Array.isArray(raw) ? raw.filter((r) => r && typeof r.id === "string" && typeof r.directory === "string") : []
  } catch {
    return []
  }
}

function storeDeletes(rows: SessionRow[]) {
  try {
    if (rows.length) localStorage.setItem(DELETES_KEY, JSON.stringify(rows))
    else localStorage.removeItem(DELETES_KEY)
  } catch {
    // Then only this window's run deletes them.
  }
}

function remember(rows: SessionRow[]) {
  const ids = new Set(rows.map((r) => r.id))
  storeDeletes([...storedDeletes().filter((r) => !ids.has(r.id)), ...rows])
}

function forget(rows: SessionRow[]) {
  const ids = new Set(rows.map((r) => r.id))
  storeDeletes(storedDeletes().filter((r) => !ids.has(r.id)))
}

let resumed = false

/** Deletes for real; the rows stay hidden until it is done, then a kept one shows again. */
async function carryOut(rows: SessionRow[]) {
  const ids = rows.map((r) => r.id)
  set({ hidden: new Set([...chrome.hidden, ...ids]) })
  await deleteSessions(rows)
  forget(rows)
  const hidden = new Set(chrome.hidden)
  for (const id of ids) hidden.delete(id)
  set({ hidden })
}

/** At start (once per window: a sign-in later mustn't cut an Undo short): deletes a window that
 * went too soon left undone. */
export async function resumeDeletes() {
  if (resumed) return
  resumed = true
  const rows = storedDeletes()
  if (rows.length === 0) return
  await carryOut(rows)
}

/**
 * Hides the sessions at once and deletes them for real after a few seconds, unless undone.
 * The session open now closes if it is one of them (Undo opens it again).
 */
export function deleteLater(rows: SessionRow[]) {
  if (rows.length === 0) return
  // A delete still waiting goes through first: only the latest can be undone.
  void flushDeletes()
  const openId = openNow()?.sessionId
  const open = openId && rows.some((r) => r.id === openId) ? openId : null
  if (open) closeSession()
  remember(rows)
  const ids = new Set(rows.map((r) => r.id))
  set({ deleting: { ids, rows, wasOpen: open }, hidden: new Set([...chrome.hidden, ...ids]) })
  timer = setTimeout(() => void flushDeletes(), UNDO_FOR)
}

export type DeleteAsk = {
  rows: SessionRow[]
  /** The worktree sessions whose changes would go; `files` null when they couldn't be counted. */
  lost: { row: SessionRow; files: number | null }[]
}

/**
 * Delete from the sidebar or the header: at once behind an Undo, unless a worktree session among
 * them has changes not applied to the main folder; then a confirm says what goes first.
 */
export async function askDelete(rows: SessionRow[]) {
  if (rows.length === 0) return
  const lost = await unappliedOf(rows)
  if (lost.length === 0) deleteLater(rows)
  else set({ deleteAsk: { rows, lost } })
}

/** The confirm's answer: delete (behind the usual Undo), or keep them. */
export function answerDelete(go: boolean) {
  const ask = chrome.deleteAsk
  if (!ask) return
  set({ deleteAsk: null })
  if (go) deleteLater(ask.rows)
}

/** "Review & apply" from the confirm: the session opens with its Review. */
export async function reviewInstead(row: SessionRow) {
  set({ deleteAsk: null })
  if (openNow()?.sessionId !== row.id) await openSession(row)
  // After the window has switched sessions (which closes Review), not before.
  setTimeout(() => setReviewing(true), 0)
}

export function undoDelete() {
  const d = chrome.deleting
  if (!d) return
  clearTimeout(timer)
  forget(d.rows)
  set({ deleting: null, hidden: new Set([...chrome.hidden].filter((id) => !d.ids.has(id))) })
  const back = d.rows.find((r) => r.id === d.wasOpen)
  if (back) void openSession(back)
}

/** Deletes what waits now: when its time is up, before the app closes, or before another delete. */
export async function flushDeletes() {
  const d = chrome.deleting
  if (!d) return
  clearTimeout(timer)
  set({ deleting: null })
  // A running session is kept, and the store's notice says why.
  await carryOut(d.rows)
}

if (typeof window !== "undefined") {
  // A closing window deletes what waited when it has the time; what it doesn't finish is
  // stored (see `remember`) and done at the next start.
  window.addEventListener("pagehide", () => void flushDeletes())
  onBeforeClose(flushDeletes)
}

// ---------------------------------------------------------------------------
// Editors
// ---------------------------------------------------------------------------

let reading: Promise<void> | null = null

/** Reads the editors once (and again when asked, after the preference changes). */
export function loadEditors(again = false) {
  if (reading && !again) return reading
  reading = currentBridge()
    .editors()
    .then(
      (editors) => set({ editors }),
      () => set({ editors: [] })
    )
  return reading
}

/** The editor files open in: the chosen one when found, else the first found; null when none. */
export function preferredEditor(editors: Editor[] | null): Editor | null {
  if (!editors || editors.length === 0) return null
  const chosen = getPrefs().general.editor
  return editors.find((e) => e.id === chosen) ?? editors[0]
}

// ---------------------------------------------------------------------------
// Updated to a new version
// ---------------------------------------------------------------------------

/** After a restart on a newer version, once: "Updated to X". The first run only remembers it. */
export async function checkUpdated() {
  let version: string
  try {
    version = (await currentBridge().about()).version
  } catch {
    return
  }
  let before: string | null = null
  try {
    before = localStorage.getItem(VERSION_KEY)
    localStorage.setItem(VERSION_KEY, version)
  } catch {
    return
  }
  if (before && before !== version && newer(version, before)) set({ updated: version })
}

export function dismissUpdated() {
  set({ updated: null })
}

/** "1.0.10" after "1.0.9"; anything unparsable counts as newer. */
export function newer(a: string, b: string) {
  const pa = a.split(/[.-]/).map(Number)
  const pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (Number.isNaN(x) || Number.isNaN(y)) return true
    if (x !== y) return x > y
  }
  return false
}

export const RELEASES = "https://github.com/Anysola/code/releases"
export const HELP = "https://www.anysola.com/help"
export const FEEDBACK = "https://account.anysola.com/support"
