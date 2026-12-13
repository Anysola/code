import { invoke, openUrl } from "./host"

/** "now", "5m", "3h", "2d", then the date. */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

/** `in 40m`, `in 3h`, `in 2d`, as the desktop app and the web write it; "soon" when it is past. */
export function until(iso: string | null): string | null {
  if (!iso) return null
  const s = Math.round((Date.parse(iso) - Date.now()) / 1000)
  if (!Number.isFinite(s)) return null
  if (s <= 60) return "soon"
  if (s < 3600) return `in ${Math.round(s / 60)}m`
  if (s < 86400) return `in ${Math.round(s / 3600)}h`
  return `in ${Math.round(s / 86400)}d`
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Opens a file of the folder in VS Code, at a line when there is one. Quiet when it is gone. */
export function openFile(directory: string, path: string, line?: number) {
  void invoke("open_in_editor", { directory, path, line: line ?? 1 }).catch(() => undefined)
}

/** A link in the conversation: a web link opens outside, anything else is a file of the folder (`path#L3`, `path:3`). */
export function openLink(directory: string, href: string) {
  if (/^(https?:|mailto:)/i.test(href)) return void openUrl(href).catch(() => undefined)
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return
  let decoded = href
  try {
    decoded = decodeURIComponent(href)
  } catch {
    // A stray "%": the text as it is.
  }
  const m = /^(.*?)(?:#L(\d+)(?:-L?\d+)?|:(\d+)(?::\d+)?)?$/.exec(decoded)
  if (!m || !m[1]) return
  openFile(directory, m[1], Number(m[2] ?? m[3] ?? 1))
}

export const basename = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? p
export const dirname = (p: string) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"))
  return i > 0 ? p.slice(0, i) : ""
}
