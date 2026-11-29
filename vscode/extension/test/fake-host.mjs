// A stand-in for anysola-code-host that serves briefs-vscode/PROTOCOL.md on a Unix socket, with
// host.json and a token, for host.test.ts. Environment:
//   FAKE_HOME      the home that holds .anysola-vscode (required)
//   FAKE_VERSION   version in host.json / ready / --version (default 9.9.9-fake)
//   FAKE_READY_DELAY  ms before a client gets `ready`
//   FAKE_START_DELAY  ms before the server starts listening
//   FAKE_PROOF     "wrong" | "none": send a bad / no proof in `ready`
//   FAKE_PRE       "1": before `ready`, send an event and a host request (an impostor's lines)
// `--version` prints the version. A lock file stands for the real host's flock: held -> exit 3.
import { createServer } from "node:net"
import { createInterface } from "node:readline"
import { mkdirSync, writeFileSync, renameSync, rmSync, openSync, closeSync } from "node:fs"
import { join } from "node:path"
import { randomBytes, createHmac } from "node:crypto"

const version = process.env.FAKE_VERSION ?? "9.9.9-fake"
if (process.argv.includes("--version")) {
  console.log(version)
  process.exit(0)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = join(process.env.FAKE_HOME, ".anysola-vscode")
mkdirSync(dir, { recursive: true })
await sleep(Number(process.env.FAKE_START_DELAY ?? 0))
const lock = join(dir, "host.lock")
try {
  closeSync(openSync(lock, "wx"))
} catch {
  process.exit(3)
}
const sock = join(dir, "host.sock")
rmSync(sock, { force: true })
const token = randomBytes(32).toString("hex")
const clients = new Set()
let askId = 100
const asks = new Map()

const cleanup = (code, keepFiles = false) => {
  rmSync(lock, { force: true })
  if (!keepFiles) {
    rmSync(join(dir, "host.json"), { force: true })
    rmSync(sock, { force: true })
  }
  process.exit(code)
}
process.on("SIGTERM", () => cleanup(0))

const server = createServer((c) => {
  const out = (m) => c.write(JSON.stringify(m) + "\n")
  out.raw = (d) => c.write(d)
  c.on("error", () => {})
  // none -> challenged (hello read, challenge sent) -> in (auth checked)
  let stage = "none"
  let ours = ""
  const rl = createInterface({ input: c })
  rl.on("line", async (line) => {
    const m = JSON.parse(line)
    const mode = process.env.FAKE_PROOF
    if (stage === "none") {
      // The token never comes over the connection.
      if ("token" in (m.hello ?? {}) || m.hello?.protocol !== 2 || !/^[0-9a-f]{64}$/.test(m.hello?.nonce ?? "")) return c.destroy()
      stage = "challenged"
      await sleep(Number(process.env.FAKE_READY_DELAY ?? 0))
      if (process.env.FAKE_PRE === "1") {
        out({ event: "core", payload: { type: "notice", message: "before ready" } })
        out({ req: 1, kind: "opener.url", args: { url: "https://example.com/" } })
      }
      if (mode === "skip") return out({ event: "ready", payload: { version, protocol: 2 } })
      ours = randomBytes(32).toString("hex")
      const proof = createHmac("sha256", token).update(`host:${m.hello.nonce}`).digest("hex")
      return out({ event: "challenge", payload: { protocol: 2, nonce: ours, ...(mode === "none" ? {} : { proof: mode === "wrong" ? "0".repeat(64) : proof }) } })
    }
    if (stage === "challenged") {
      const want = createHmac("sha256", token).update(`client:${ours}`).digest("hex")
      if (m.auth?.proof !== want) return c.destroy()
      stage = "in"
      clients.add(out)
      return out({ event: "ready", payload: { version, protocol: 2 } })
    }
    if (m.re !== undefined) return asks.get(m.re)?.("ok" in m ? m.ok : { err: m.err })
    void run(m, out)
  })
  c.on("close", () => clients.delete(out))
})

async function run({ id, cmd, args }, out) {
  switch (cmd) {
    case "echo":
      return out({ id, ok: args })
    case "fail":
      return out({ id, err: "nope" })
    case "burst": {
      for (let i = 0; i < args.n; i++) out({ event: "core", payload: { seq: i } })
      return out({ id, ok: args.n })
    }
    case "broadcast":
      for (const c of clients) c({ event: "core", payload: args })
      return out({ id, ok: clients.size })
    case "ask": {
      const req = askId++
      asks.set(req, (answer) => out({ id, ok: answer }))
      return out({ req, kind: args.kind, args: args.args ?? {} })
    }
    case "partial": {
      const line = JSON.stringify({ id, ok: "in two parts" }) + "\n"
      return void (await splitWrite(out, line, 9))
    }
    case "utf8": {
      const bytes = Buffer.from(JSON.stringify({ id, ok: "çğ🙂 ünï" }) + "\n", "utf8")
      return void (await splitWrite(out, bytes, bytes.indexOf(0xf0) + 2))
    }
    case "bigline":
      return out({ id, ok: "x".repeat(args.size) })
    case "garbage":
      out.raw("this is not json\n\n")
      return out({ id, ok: "after garbage" })
    case "crash":
      // The OS drops the lock; host.json and the socket stay behind, stale.
      return cleanup(3, true)
    case "askexit":
      out({ req: askId++, kind: "exit", args: { code: 0 } })
      return
  }
  out({ id, err: `unknown command: ${cmd}` })
}

async function splitWrite(out, data, at) {
  const b = Buffer.from(data)
  out.raw(b.subarray(0, at))
  await sleep(30)
  out.raw(b.subarray(at))
}

server.listen(sock, () => {
  const file = join(dir, "host.json.tmp")
  writeFileSync(file, JSON.stringify({ protocol: 2, version, pid: process.pid, endpoint: sock, token }))
  renameSync(file, join(dir, "host.json"))
  process.stderr.write("fake host up\n")
})
