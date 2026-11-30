// Folder paths as the host stores them against the ones VS Code gives. No imports: the panel builds this file too.

/** `\` to `/`, no trailing slash. */
export function normalize(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "")
  return s === "" && p !== "" ? "/" : s
}

/** A Windows path (drive letter or UNC): compared without case, as the file system does. */
const windows = (p: string) => /^[A-Za-z]:([\\/]|$)/.test(p) || p.startsWith("\\\\")

/** The same folder: `C:\w` and `c:/w/` are one; on other systems case counts. */
export function samePath(a: string, b: string): boolean {
  const x = normalize(a)
  const y = normalize(b)
  return windows(a) || windows(b) ? x.toLowerCase() === y.toLowerCase() : x === y
}

/** Is `file` the folder or below it. Both absolute. */
export function inside(folder: string, file: string): boolean {
  const f = normalize(folder)
  const p = normalize(file)
  const [a, b] = windows(folder) || windows(file) ? [f.toLowerCase(), p.toLowerCase()] : [f, p]
  return b === a || b.startsWith(a.endsWith("/") ? a : a + "/")
}

/** A path inside a folder that holds credentials (`.ssh`, `.aws`, ...): everything under it counts. */
export function inSecretDir(file: string): boolean {
  const parts = normalize(file).toLowerCase().split("/")
  const dirs = parts
  if (dirs.some((d) => [".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure"].includes(d))) return true
  return dirs.some((d, i) => d === ".config" && dirs[i + 1] === "gcloud")
}

/** Files that must not go to the model on their own: keys, tokens, credentials. */
export function isSensitive(file: string): boolean {
  const parts = normalize(file).toLowerCase().split("/")
  const name = parts.pop() ?? ""
  const dir = parts.pop() ?? ""
  return (
    inSecretDir(file) ||
    /^\.env(\.|rc$|$)/.test(name) ||
    /\.(pem|key|p12|pfx|jks|keystore)$/.test(name) ||
    /^id_(rsa|ed25519|ecdsa|dsa)/.test(name) ||
    name === ".npmrc" ||
    name === ".netrc" ||
    name === ".git-credentials" ||
    name === ".pgpass" ||
    name === ".pypirc" ||
    name === "kubeconfig" ||
    (dir === ".kube" && name === "config") ||
    (dir === ".docker" && name === "config.json") ||
    /\.tfvars$/.test(name) ||
    /\.tfstate(\.|$)/.test(name) ||
    /^service[-_]account.*\.json$/.test(name) ||
    /^credentials/.test(name) ||
    /^secrets?(\.|$)/.test(name)
  )
}
