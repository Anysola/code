// Images the chat page attaches: what the extension reads from the file dialog and keeps for a hidden page.
// No imports: the test reads this file too.

export type Attachment = { mime: string; data: string; name: string }

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const IMAGE_MAX_COUNT = 10
/** One kept image as base64 (5 MiB of bytes is 6.7 MB of base64; the rest is slack). */
export const IMAGE_MAX_BASE64 = 7_500_000
export const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

/** The image type the bytes themselves say (never the file name), or null. */
export function sniffImage(b: Uint8Array): string | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((v, k) => b[i + k] === v)
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png"
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg"
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif"
  // RIFF....WEBP
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp"
  return null
}

/** Controls, bidirectional and zero-width characters (built from code points: no invisible characters in the source). */
const UNSAFE = new RegExp("[" + [[0, 31], [127, 159], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => String.fromCharCode(a!) + "-" + String.fromCharCode(b!)).join("") + "]+", "g")

/** A file name for the chip: the last part, no control or bidirectional characters, bounded. */
export function plainName(name: string): string {
  const flat = (name.split(/[\\/]/).pop() ?? "").replace(UNSAFE, " ").trim()
  return (flat || "image").slice(0, 200)
}

/** The page's draft images, checked: the whole list or null (any bad item, too many, too big, a type that is not an image). */
export function validDraft(v: unknown): Attachment[] | null {
  if (!Array.isArray(v) || v.length > IMAGE_MAX_COUNT) return null
  const out: Attachment[] = []
  for (const i of v) {
    if (!i || typeof i !== "object") return null
    const { mime, data, name } = i as Record<string, unknown>
    if (typeof mime !== "string" || typeof data !== "string" || typeof name !== "string") return null
    if (!IMAGE_MIMES.has(mime) || data.length === 0 || data.length > IMAGE_MAX_BASE64 || name.length > 1000) return null
    out.push({ mime, data, name })
  }
  return out
}
