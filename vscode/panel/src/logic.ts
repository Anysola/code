// The panel's small pure rules, kept apart from the page (no DOM, no VS Code API) so `test/logic.test.ts` can run them.
import type { FormField } from "../../../desktop/src/bridge"

/** `@path`, or `@"path"` when the path has whitespace, so the agent gets the whole path. */
export const mentionOf = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`)

/** What the caret is typing: a `/` command at the start of the message, or an `@` mention. */
export function mentionAt(text: string, caret: number): { kind: "/" | "@"; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const slash = /^\/(\S*)$/.exec(before)
  if (slash) return { kind: "/", query: slash[1]!, start: 0 }
  // A path with spaces is written `@"my dir/a file.ts"`: the quote opens a mention that goes on past spaces.
  const quoted = /(^|\s)@"([^"\n]*)$/.exec(before)
  if (quoted) return { kind: "@", query: quoted[2]!, start: before.length - quoted[2]!.length - 2 }
  const at = /(^|\s)@(\S*)$/.exec(before)
  return at ? { kind: "@", query: at[2]!, start: before.length - at[2]!.length - 1 } : null
}

/** `unrewind`: Redo takes back the text a rewind put in front of the box, only where it still is as it was put. */
export type DraftKind = "mention" | "restore" | "edit" | "unrewind" | "recall"

/**
 * What the message box becomes when something arrives for it. It never replaces what is typed:
 * a mention goes in at the caret (`caret` null: no caret yet, so at the end, with a space), a message taken back from the
 * queue goes in front, and a message that never went fills an empty box only; otherwise it is `unsent`, kept aside.
 */
export function applyDraft(text: string, caret: number | null, kind: DraftKind, incoming: string): { text: string; caret: number; unsent?: string } {
  if (kind === "mention") {
    // A mention that brings its own trailing space (the extension's list) gets one space after it, not two.
    incoming = incoming.trimEnd()
    const at = caret === null ? text.length : Math.min(Math.max(caret, 0), text.length)
    const before = text.slice(0, at)
    const after = text.slice(at)
    const lead = before && !/\s$/.test(before) ? " " : ""
    const tail = /^\s/.test(after) ? "" : " "
    return { text: before + lead + incoming + tail + after, caret: before.length + lead.length + incoming.length + 1 }
  }
  // A recalled message is shown only where `recallStep` allowed it: the box was empty or held the one recalled before.
  if (kind === "recall") return { text: incoming, caret: incoming.length }
  if (kind === "unrewind") {
    if (text === incoming) return { text: "", caret: 0 }
    if (text.startsWith(`${incoming}\n\n`)) return { text: text.slice(incoming.length + 2), caret: 0 }
    return { text, caret: caret ?? text.length }
  }
  if (kind === "edit") return { text: text.trim() ? `${incoming}\n\n${text}` : incoming, caret: incoming.length }
  if (!text.trim()) return { text: incoming, caret: incoming.length }
  // The same words are there already (the failed send and its event both bring them back): nothing to offer.
  return text.trim() === incoming.trim() ? { text, caret: caret ?? text.length } : { text, caret: caret ?? text.length, unsent: incoming }
}

/** What one form field sends: a number as a number (a default can be text), an empty box as nothing, a switch as true or false. */
export function formValue(x: Pick<FormField, "type">, v: unknown): unknown {
  if (x.type === "boolean") return v ?? false
  if (x.type === "number" || x.type === "integer") {
    if (v === "" || v === undefined || v === null) return undefined
    const n = typeof v === "number" ? v : Number(v)
    return Number.isFinite(n) ? (x.type === "integer" ? Math.trunc(n) : n) : undefined
  }
  return v === "" ? undefined : v
}

/**
 * ArrowUp / ArrowDown through the messages sent before (`history`, newest first; `at` the one shown, null when none).
 * It acts only on an empty box, or on the recalled text left as it was with the caret on the first line (Up) or the last (Down):
 * anything typed ends the walk, so recall never replaces typed text. Past the newest, Down returns to the empty box.
 */
export function recallStep(key: "up" | "down", text: string, caret: number, history: string[], at: number | null): { at: number | null; text: string } | null {
  const shown = at !== null && at < history.length && text === history[at]
  if (key === "up") {
    if (history.length === 0 || !(text === "" || (shown && !text.slice(0, caret).includes("\n")))) return null
    const next = at === null || !shown ? 0 : Math.min(at + 1, history.length - 1)
    return { at: next, text: history[next]! }
  }
  if (!shown || text.slice(caret).includes("\n")) return null
  return at === 0 ? { at: null, text: "" } : { at: at! - 1, text: history[at! - 1]! }
}

/** The panel's own `/` commands that need no text after them. */
export const OWN_NAMES = ["undo", "redo", "retry", "compact", "new", "plan", "build"] as const
export type OwnName = (typeof OWN_NAMES)[number]

/** What a message box line is when it is one of the panel's own commands (`/undo`, `/btw why?`, `/memory note`), else null. */
export function ownCommand(text: string): { name: OwnName | "btw" | "memory"; arg: string } | null {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return null
  const name = m[1]!
  const arg = (m[2] ?? "").trim()
  if (name === "btw" || name === "memory") return { name, arg }
  return arg === "" && (OWN_NAMES as readonly string[]).includes(name) ? { name: name as OwnName, arg } : null
}

/** The `data:` URL's payload: base64 without the prefix. */
export const base64Of = (url: string) => url.slice(url.indexOf(",") + 1)

/** The URIs in a dropped `uri-list` (one per line, `#` lines are comments). */
export const uriList = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
