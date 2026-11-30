// The `diagnostics` request of PROTOCOL.md: what VS Code shows as Problems for a file the agent just wrote.
// No imports of vscode (`requests.ts` hands in a small facade), so `npm test` covers it like `paths.ts`.
import { createHash } from "node:crypto"

import { inSecretDir, inside, isSensitive, normalize, samePath } from "./paths.ts"

export type Item = { line: number; col: number; severity: "error" | "warning"; message: string; source?: string }
/** `{ok: null}`: unknown. Only a NON-EMPTY list is ever sent: "clean" is never claimed (it reads like unknown to the model, but would skip the language servers). */
export type DiagnosticsAnswer = { ok: null } | { ok: { diagnostics: Item[] } }

/** A diagnostic as VS Code holds it (`severity`: 0 Error, 1 Warning, 2 Information, 3 Hint; positions 0-based). */
export type Raw = { severity: number; line: number; character: number; message: string; source?: string }
/** A document VS Code already has loaded (`file:` scheme), as it is: `uri` is its own, never rebuilt from a path. */
export type Doc = { uri: unknown; fsPath: string; isDirty: boolean; isClosed: boolean; languageId: string; getText(): string }
export type Subscription = { dispose(): void }

/** What the logic needs from VS Code. Paths are file-system paths (`fsPath`). */
export type Facade = {
  windows: boolean
  /** The `file:` workspace folders of this window. */
  folders(): string[]
  /** `fs.realpathSync.native`; undefined when the path can't be resolved. */
  realpath(p: string): string | undefined
  /** `workspace.textDocuments` with the `file:` scheme: only what VS Code already has loaded. Nothing is ever opened. */
  loaded(): Doc[]
  /** A document's text changed (also: loaded again from disk). */
  onTextChange(listener: (path: string) => void): Subscription
  /** `languages.onDidChangeDiagnostics`: the paths whose diagnostics changed. */
  onDiagnostics(listener: (paths: string[]) => void): Subscription
  /** `languages.getDiagnostics(doc.uri)`. */
  diagnostics(doc: Doc): Raw[]
  /** The file is the input of a tab of this window (text, or the modified side of a diff). */
  inTab(p: string): boolean
}

export type Timing = {
  /** For the document to show the written text (VS Code reloads a clean open document after the file event). */
  matchMs: number
  /** The longest wait for a diagnostics update after the text matched (a bucket with no history waits this long). */
  updateMs: number
  /** A learned wait is `2 x the upper median of the recent times-to-quiet + slack`, kept between `minWindowMs` and `updateMs`. */
  minWindowMs: number
  slackMs: number
  /** A bucket that never saw an update and missed this many times in a row is not waited for... */
  skipAfter: number
  /** ...except on every this-many-th request, so a provider that starts late is found again. */
  retryEvery: number
  /** After an update, in case a second provider lands later; extended once per new update. */
  settleMs: number
  maxExtensions: number
  /** The whole request, whatever happens (the host stops waiting a little later). */
  totalMs: number
  pollMs: number
}

export const TIMING: Timing = { matchMs: 1500, updateMs: 2500, minWindowMs: 800, slackMs: 300, skipAfter: 2, retryEvery: 10, settleMs: 300, maxExtensions: 5, totalMs: 3500, pollMs: 100 }

/** Items kept of one answer, and characters of a message and a source. */
export const MAX_ITEMS = 200
export const MAX_TEXT = 2000
export const MAX_SOURCE = 100

const unknown: DiagnosticsAnswer = { ok: null }

/** The upper median: one outlier among the last 8 cannot pin the wait at its cap, a consistently slow provider still raises it. */
const upperMedian = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

type Bucket = { latencies: number[]; misses: number; skipped: number }

/**
 * What this window has learned about how fast diagnostics follow a matched text, per bucket (language, file in a tab or
 * not): VS Code's TypeScript, for one, reports only files shown in tabs, and no event comes when the markers stay empty.
 * It only ever shortens a wait or skips one (answer: unknown); it never makes an answer "clean".
 */
export class Learned {
  #buckets = new Map<string, Bucket>()
  #watching = new Map<string, (since: number) => void>()
  /**
   * One passive listener per document: a newer request for it (which began at `since`) replaces the older one, which is
   * told `since` so it can still record what it saw before that.
   */
  watch(file: string, since: number, end: (since: number) => void): void {
    this.#watching.get(file)?.(since)
    this.#watching.set(file, end)
  }
  unwatch(file: string, end: (since: number) => void): void {
    if (this.#watching.get(file) === end) this.#watching.delete(file)
  }
  /** The latencies a bucket keeps (the last 8), for tests. */
  observed(key: string): number[] {
    return [...this.#bucket(key).latencies]
  }
  #bucket(key: string): Bucket {
    let b = this.#buckets.get(key)
    if (!b) this.#buckets.set(key, (b = { latencies: [], misses: 0, skipped: 0 }))
    return b
  }
  /** How long to wait for an update; 0: do not wait (answer unknown). */
  wait(key: string, t: Timing): number {
    const b = this.#bucket(key)
    if (b.latencies.length === 0) {
      if (b.misses >= t.skipAfter && ++b.skipped % t.retryEvery !== 0) return 0
      return t.updateMs
    }
    return Math.min(t.updateMs, Math.max(t.minWindowMs, 2 * upperMedian(b.latencies) + t.slackMs))
  }
  /** The updates went quiet `latency` ms after the match (the LAST update of the wait, not the first). */
  hit(key: string, latency: number): void {
    const b = this.#bucket(key)
    b.latencies.push(Math.max(0, latency))
    if (b.latencies.length > 8) b.latencies.shift()
    b.misses = 0
  }
  /** The wait ended with no update. */
  miss(key: string): void {
    this.#bucket(key).misses++
  }
}

/** One per window (the extension process). */
export const learned = new Learned()

/** `\\?\C:\x` and `\\?\UNC\h\s` (the host's `real_path` may give them on Windows) as `C:\x` and `\\h\s`; `//?/` too. */
export function plain(p: string): string {
  const s = p.replace(/^\/\/\?\//, "\\\\?\\")
  if (/^\\\\\?\\UNC\\/i.test(s)) return "\\\\" + s.slice(8)
  const m = /^\\\\\?\\([A-Za-z]:(?:[\\/]|$))/.exec(s)
  return m ? s.slice(4) : p
}

const absolute = (p: string, windows: boolean) => p.startsWith("/") || (windows && (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\")))

export type Args = { path: string; sha256: string; length: number }

/** Strict: anything else is unknown. */
export function parseArgs(a: unknown): Args | undefined {
  if (!a || typeof a !== "object" || Array.isArray(a)) return undefined
  const { path, sha256, length } = a as Record<string, unknown>
  if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) return undefined
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return undefined
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) return undefined
  return { path, sha256, length }
}

/** The `\\?\` form is for Windows alone; elsewhere a backslash is a character of a name that no path logic may re-read as a separator. */
const hasBackslash = (p: string) => p.includes("\\")

/**
 * The real path of the requested file when it is this window's to answer for: absolute, inside one of this window's
 * `file:` folders by REAL path (both sides resolved), not a notebook, and neither the given nor the real path sensitive.
 * Nothing re-spells a path after it is resolved. Undefined: not ours.
 */
export function locate(path: string, f: Pick<Facade, "windows" | "folders" | "realpath">): string | undefined {
  const given = plain(path)
  if (!absolute(given, f.windows)) return undefined
  if (!f.windows && hasBackslash(given)) return undefined
  if (/\.ipynb$/i.test(given) || isSensitive(given) || inSecretDir(given)) return undefined
  const real = f.realpath(given)
  if (real === undefined) return undefined
  const file = plain(real)
  if (!f.windows && hasBackslash(file)) return undefined
  if (/\.ipynb$/i.test(file) || isSensitive(file) || inSecretDir(file)) return undefined
  for (const folder of f.folders()) {
    const root = f.realpath(folder)
    if (root === undefined) continue
    const base = plain(root)
    if (!f.windows && hasBackslash(base)) continue
    if (!inside(base, file) || normalize(base) === normalize(file)) continue
    return file
  }
  return undefined
}

/** The loaded document whose real path is `file` (compared as paths, never by re-spelling). */
function loadedDoc(file: string, f: Pick<Facade, "loaded" | "realpath">): Doc | undefined {
  for (const doc of f.loaded()) {
    const real = f.realpath(doc.fsPath)
    if (real !== undefined && samePath(plain(real), file)) return doc
  }
  return undefined
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function matches(doc: Doc, a: Args): boolean {
  const text = doc.getText()
  return text.length === a.length && createHash("sha256").update(text, "utf8").digest("hex") === a.sha256
}

export function toItems(raw: Raw[]): Item[] {
  const items: Item[] = []
  for (const d of raw) {
    const severity = d.severity === 0 ? "error" : d.severity === 1 ? "warning" : undefined
    if (!severity) continue
    if (!Number.isSafeInteger(d.line) || !Number.isSafeInteger(d.character) || d.line < 0 || d.character < 0) continue
    const item: Item = { line: d.line + 1, col: d.character + 1, severity, message: String(d.message).slice(0, MAX_TEXT) }
    if (typeof d.source === "string" && d.source) item.source = d.source.slice(0, MAX_SOURCE)
    items.push(item)
  }
  // Errors first, so the cap never drops one for a warning.
  items.sort((x, y) => (x.severity === y.severity ? x.line - y.line || x.col - y.col : x.severity === "error" ? -1 : 1))
  return items.slice(0, MAX_ITEMS)
}

/** The answer to a `diagnostics` request. Never throws; never turns a timeout or a doubt into "clean". */
export async function answerDiagnostics(raw: unknown, f: Facade, timing: Timing = TIMING, memory: Learned = learned): Promise<DiagnosticsAnswer> {
  const args = parseArgs(raw)
  if (!args) return unknown
  let file: string | undefined
  let doc: Doc | undefined
  try {
    file = locate(args.path, f)
    // Only a document VS Code already has loaded: none is opened, so nothing outside what the user has open is read.
    doc = file === undefined ? undefined : loadedDoc(file, f)
  } catch {
    return unknown
  }
  if (doc === undefined) return unknown
  const document = doc
  const realFile = file as string
  const own = document.fsPath
  const subscriptions: Subscription[] = []
  let over = false
  let wake: (() => void) | undefined
  const waitFor = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.max(0, ms))
      function done() {
        clearTimeout(timer)
        if (wake === done) wake = undefined
        resolve()
      }
      wake = done
    })
  const ring = () => wake?.()
  let matched = false
  let updates = 0
  let lastUpdate = 0
  const run = async (): Promise<DiagnosticsAnswer> => {
    const start = Date.now()
    // Before anything is checked, so an event between the match and a later subscribe is never missed.
    subscriptions.push(
      f.onTextChange((p) => {
        if (samePath(p, own)) ring()
      }),
      f.onDiagnostics((paths) => {
        if (!matched || !paths.some((p) => samePath(p, own))) return
        updates++
        lastUpdate = Date.now()
        ring()
      }),
    )
    if (over || document.isDirty || document.isClosed) return unknown
    // 1. The document shows what was written (a clean open document is loaded again after the file event).
    while (!matches(document, args)) {
      if (over || document.isDirty || document.isClosed) return unknown
      const left = start + timing.matchMs - Date.now()
      if (left <= 0) return unknown
      await waitFor(Math.min(timing.pollMs, left))
    }
    // Synchronous from the match to here: an update arriving from now on counts.
    matched = true
    const matchedAt = Date.now()
    // 2. Collect updates for as long as this kind of file has taken to go quiet before: a fast provider's empty list
    // must not decide before a slower one lands. A new update inside the settle time extends it a few times.
    const key = `${document.languageId}|${f.inTab(own)}`
    const window = memory.wait(key, timing)
    if (window <= 0) return unknown
    // Late learning: keep listening (without delaying the answer) until `updateMs` from the match, so a provider slower
    // than this wait still teaches the bucket; one passive listener per document. It counts only updates that belong to
    // this write: it stops as soon as the document no longer holds the written text (a newer edit, the user typing); the
    // learned wait takes the upper median, so an occasional unrelated late update cannot pin it at the cap.
    const seen: number[] = []
    let stopped = false
    const passiveSub = f.onDiagnostics((paths) => {
      if (stopped || !paths.some((p) => samePath(p, own))) return
      const now = Date.now()
      if (document.isDirty || document.isClosed || !matches(document, args)) {
        stopped = true
        return
      }
      seen.push(now)
    })
    let finished = false
    const stop = () => {
      finished = true
      clearTimeout(timer)
      try {
        passiveSub.dispose()
      } catch {
        // nothing to do
      }
    }
    const record = (before: number) => {
      const times = seen.filter((t) => t < before)
      if (times.length > 0) memory.hit(key, Math.max(...times) - matchedAt)
    }
    const finish = () => {
      if (finished) return
      stop()
      memory.unwatch(realFile, replaced)
      record(Infinity)
    }
    // A newer request for this document: what was seen before it began still teaches the bucket.
    const replaced = (since: number) => {
      if (finished) return
      stop()
      record(since)
    }
    const timer = setTimeout(finish, Math.max(0, matchedAt + timing.updateMs - Date.now()))
    timer.unref?.()
    memory.watch(realFile, start, replaced)
    let end = matchedAt + window
    let counted = 0
    let extensions = 0
    for (;;) {
      if (over) return unknown
      if (updates !== counted) {
        counted = updates
        if (extensions < timing.maxExtensions) {
          extensions++
          end = Math.max(end, lastUpdate + timing.settleMs)
        }
      }
      const left = Math.min(end, start + timing.totalMs) - Date.now()
      if (left <= 0) break
      await waitFor(left)
    }
    if (updates === 0) {
      memory.miss(key)
      return unknown
    }
    const items = toItems(f.diagnostics(document))
    // No Problems: unknown, never "clean" (the language servers still get their turn).
    if (items.length === 0) return unknown
    // Still the same text, still not edited by the user meanwhile.
    if (over || document.isDirty || document.isClosed || !matches(document, args)) return unknown
    return { ok: { diagnostics: items } }
  }
  const limit = new Promise<DiagnosticsAnswer>((resolve) => {
    const timer = setTimeout(() => resolve(unknown), timing.totalMs)
    subscriptions.push({ dispose: () => clearTimeout(timer) })
  })
  try {
    return await Promise.race([run().catch(() => unknown), limit])
  } catch {
    return unknown
  } finally {
    over = true
    ring()
    for (const s of subscriptions) {
      try {
        s.dispose()
      } catch {
        // nothing to do
      }
    }
  }
}
