// Applies the unified-diff hunks a permission request carries (`files[].patch`, core
// `tool/edit/diff.rs`, jsdiff's format) to a file's current text. No `vscode` import: `npm test` runs it.

export type PatchFile = { file: string; patch: string; status: "added" | "modified" | "deleted" }

type Hunk = { oldStart: number; oldCount: number; lines: string[] }

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function parse(patch: string): Hunk[] | null {
  const hunks: Hunk[] = []
  let cur: Hunk | null = null
  for (let line of patch.split("\n")) {
    // The core keeps a CRLF file's "\r" on every body line; the text is compared with LF endings.
    if (line.endsWith("\r")) line = line.slice(0, -1)
    const h = HEADER.exec(line)
    if (h) {
      cur = { oldStart: Number(h[1]), oldCount: h[2] === undefined ? 1 : Number(h[2]), lines: [] }
      hunks.push(cur)
      continue
    }
    // Index:, ===, --- and +++ lines before the first hunk.
    if (!cur) continue
    if (line === "") continue
    const c = line[0]
    if (c === " " || c === "-" || c === "+" || c === "\\") cur.lines.push(line)
    else return null
  }
  return hunks.length ? hunks : null
}

/** The text after the patch, or null when it does not fit the text (the file changed since the ask). */
export function applyPatch(original: string, patch: string): string | null {
  const hunks = parse(patch)
  if (!hunks) return null
  const crlf = original.includes("\r\n")
  const text = crlf ? original.replace(/\r\n/g, "\n") : original
  const eofNewline = text === "" || text.endsWith("\n")
  const src = text === "" ? [] : (eofNewline ? text.slice(0, -1) : text).split("\n")
  let endsWithNewline = eofNewline
  const out: string[] = []
  let at = 0
  for (const hunk of hunks) {
    const oldSide: string[] = []
    const newSide: string[] = []
    let prev = ""
    for (const line of hunk.lines) {
      const c = line[0]
      if (c === "\\") {
        // "\ No newline at end of file" belongs to the line just before it.
        if (prev === "+" || prev === " ") endsWithNewline = false
        else if (prev === "-") endsWithNewline = true
        continue
      }
      prev = c
      const body = line.slice(1)
      if (c !== "+") oldSide.push(body)
      if (c !== "-") newSide.push(body)
    }
    // A hunk with no old lines inserts after the line it names.
    const wanted = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1
    const found = locate(src, oldSide, wanted, at)
    if (found < 0) return null
    out.push(...src.slice(at, found), ...newSide)
    at = found + oldSide.length
  }
  out.push(...src.slice(at))
  let result = out.join("\n") + (endsWithNewline && out.length > 0 ? "\n" : "")
  if (crlf) result = result.replace(/\n/g, "\r\n")
  return result
}

/** Where `old` sits in `src` at or after `min`: the named line first, then the nearest line around it. */
function locate(src: string[], old: string[], wanted: number, min: number): number {
  const fits = (i: number) => i >= min && i + old.length <= src.length && old.every((l, k) => src[i + k] === l)
  if (fits(wanted)) return wanted
  for (let d = 1; d <= 60; d++) {
    if (fits(wanted - d)) return wanted - d
    if (fits(wanted + d)) return wanted + d
  }
  return -1
}

/** The text the file would have: `current` is null for a file that is not there. */
export function proposedText(current: string | null, file: PatchFile): string | null {
  if (file.status === "deleted") return ""
  // An "added" file that exists now was made since the ask: the patch does not describe it.
  if (file.status === "added" && current !== null) return null
  return applyPatch(current ?? "", file.patch)
}
