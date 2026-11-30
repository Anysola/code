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

/** The mention for an absolute path: relative to the folder when inside it, absolute otherwise. */
export function mentionFor(folder: string | null, abs: string, isDir: boolean): Mention {
  const p = normalize(abs)
  const within = !!folder && inside(folder, abs)
  let shown = p
  if (within && folder) {
    const f = normalize(folder)
    shown = p.length > f.length ? p.slice(f.length).replace(/^\/+/, "") : "."
  }
  const dir = isDir && !shown.endsWith("/") ? shown + "/" : shown
  const risk = !within ? "outside" : isSensitive(abs) ? "secret" : null
  return { text: mentionOf(dir), risk, label: p.split("/").pop() || p }
}

/** Mentions joined by spaces (no duplicates), or null when there are none. */
export function joinMentions(list: Mention[]): string | null {
  const seen = new Set<string>()
  for (const m of list) seen.add(m.text)
  return seen.size ? [...seen].join(" ") : null
}
