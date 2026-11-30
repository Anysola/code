// `@` mentions for files that VS Code hands over (Explorer, editor tabs, drops). No imports of vscode: the test reads this file too.
import { inside, isSensitive, normalize } from "./paths.ts"

/** `@path`, or `@"path"` when it has whitespace (the panel's `mentionOf` in `logic.ts`). */
export const mentionOf = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`)

export type Mention = {
  /** `@src/a.ts`; a folder ends in `/`. */
  text: string
  /** Why it must not go in silently: the user is asked first. */
  risk: "outside" | "secret" | null
  /** Short name for that question. */
  label: string
}

/** A path the `@"path"` form cannot carry: a quote in it would end the mention early. The panel's `mentionOf` has the same limit. */
export const unquotable = (path: string) => path.includes('"')

/** A `..` segment: `/w/../etc` starts with `/w/` but is not in it. */
export const hasDotDot = (path: string) => normalize(path).split("/").includes("..")

/** A path VS Code handed over that is not a plain location: a backslash (not Windows), or UNC (`\\host`, `//host`) on Windows. */
export function oddPath(decoded: string, windows: boolean): boolean {
  if (windows) return decoded.startsWith("\\\\") || decoded.startsWith("//")
  return decoded.includes("\\")
}

/**
 * The mention for an absolute path: relative to the folder when inside it, absolute otherwise.
 * `real` is the same path and folder with symlinks resolved (the host's `realpath`): the inside test and the secret
 * test use it too, so a link inside the folder that points out counts as outside. The text shows what the user sees.
 */
export function mentionFor(folder: string | null, abs: string, isDir: boolean, real?: { path: string; folder: string | null }): Mention {
  const p = normalize(abs)
  const rp = real?.path ?? abs
  const rf = real ? real.folder : folder
  const within = !!folder && !hasDotDot(abs) && inside(folder, abs) && (!real || (!!rf && inside(rf, rp)))
  let shown = within ? p : normalize(rp)
  if (within && folder) {
    const f = normalize(folder)
    shown = p.length > f.length ? p.slice(f.length).replace(/^\/+/, "") : "."
  }
  const dir = isDir && !shown.endsWith("/") ? shown + "/" : shown
  const risk = !within ? "outside" : isSensitive(abs) || isSensitive(rp) ? "secret" : null
  return { text: mentionOf(dir), risk, label: p.split("/").pop() || p }
}

/** Mentions joined by spaces (no duplicates), or null when there are none. */
export function joinMentions(list: Mention[]): string | null {
  const seen = new Set<string>()
  for (const m of list) seen.add(m.text)
  return seen.size ? [...seen].join(" ") : null
}
