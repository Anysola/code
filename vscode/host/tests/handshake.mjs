// The real host's handshake over its real endpoint (a Unix socket, or a named pipe on Windows):
// the token never goes over the connection, the host proves it knows it, a wrong client proof is
// closed without `ready`, and a proven client gets `ready` and a command's answer. drive.py checks
// much more but runs on Linux only; this runs on Windows too (CI `vscode` job).
// Usage: node vscode/host/tests/handshake.mjs <anysola-code-host binary>
import { spawn } from "node:child_process"
import { createHmac, randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const binary = process.argv[2] && resolve(process.argv[2])
if (!binary) throw new Error("usage: handshake.mjs <anysola-code-host>")
const home = mkdtempSync(join(tmpdir(), "anysola-handshake-"))
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  XDG_CACHE_HOME: join(home, ".cache"),
  ANYSOLA_HOST_SELFTEST: "1",
}
const host = spawn(binary, [], { env, cwd: home, stdio: "ignore" })
const info_path = join(home, ".anysola-vscode", "host.json")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(detail)}`)
  if (!ok) failed++
}
const hmac = (token, text) => createHmac("sha256", token).update(text).digest("hex")

/** Connects; `auth(token, theirNonce)` gives the proof to send (null: send nothing). */
function session(endpoint, token, auth) {
  return new Promise((resolve) => {
    const lines = []
    const c = connect(endpoint)
    const nonce = randomBytes(32).toString("hex")
    let buf = ""
    let sent = ""
    const finish = (why) => {
      c.destroy()
      resolve({ lines, why, sent, nonce })
    }
    c.on("error", () => finish("error"))
    c.on("close", () => finish("closed"))
    c.setTimeout(15000, () => finish("timeout"))
    c.on("connect", () => {
      const hello = JSON.stringify({ hello: { protocol: 2, nonce } }) + "\n"
      sent += hello
      c.write(hello)
    })
    c.on("data", (d) => {
      buf += d.toString("utf8")
      let at
      while ((at = buf.indexOf("\n")) >= 0) {
        const m = JSON.parse(buf.slice(0, at))
        buf = buf.slice(at + 1)
        lines.push(m)
        if (m.event === "challenge") {
          const proof = auth(token, String(m.payload?.nonce))
          if (proof === null) continue
          const line = JSON.stringify({ auth: { proof } }) + "\n"
          sent += line
          c.write(line)
        } else if (m.event === "ready") {
          const line = JSON.stringify({ id: 1, cmd: "about" }) + "\n"
          sent += line
          c.write(line)
        } else if (m.id === 1) {
          finish("answered")
        }
      }
    })
  })
}

try {
  for (let i = 0; i < 300 && !existsSync(info_path); i++) await sleep(100)
  check("host.json appears", existsSync(info_path))
  const info = JSON.parse(readFileSync(info_path, "utf8"))
  check("host.json says protocol 2", info.protocol === 2, info.protocol)

  const good = await session(info.endpoint, info.token, (t, n) => hmac(t, `client:${n}`))
  const challenge = good.lines.find((m) => m.event === "challenge")?.payload ?? {}
  check("the host proves it knows the token over our nonce", challenge.proof === hmac(info.token, `host:${good.nonce}`), challenge)
  check("a proven client gets ready, then an answer", good.why === "answered"
    && good.lines.some((m) => m.event === "ready" && m.payload?.protocol === 2), good.lines.slice(0, 3))
  check("the token never went over the connection", !good.sent.includes(info.token))

  const bad = await session(info.endpoint, "0".repeat(64), (t, n) => hmac(t, `client:${n}`))
  check("a wrong client proof is closed without ready", bad.why === "closed" && !bad.lines.some((m) => m.event === "ready"), bad)
  const silent = await session(info.endpoint, info.token, () => null)
  check("no proof is closed without ready", silent.why === "closed" && !silent.lines.some((m) => m.event === "ready"), silent)
} finally {
  host.kill()
  await sleep(500)
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {}
}
if (failed) {
  console.log(`${failed} check(s) failed`)
  process.exit(1)
}
console.log("all checks passed")
