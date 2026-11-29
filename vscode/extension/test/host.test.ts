import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { after } from "node:test"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { Host, InvokeError, LineSplitter, RestartGate, forgetBinaryVersions, isOurEndpoint, readInfo, type HostAnswer, type HostOptions, type HostRequest } from "../src/host.ts"

const fake = fileURLToPath(new URL("./fake-host.mjs", import.meta.url))
const exit3 = fileURLToPath(new URL("./exit3.mjs", import.meta.url))

type Seen = { events: { event: string; payload: unknown }[]; requests: HostRequest[]; logs: string[]; exits: { requested: boolean; message: string }[]; mismatches: string[][] }

const homes: string[] = []
const kids: ChildProcess[] = []
const hosts: Host[] = []

/** A short home: the socket path must stay under the platform's limit. */
function home(): string {
  const h = mkdtempSync(path.join(tmpdir(), "av-"))
  homes.push(h)
  return h
}

function make(h: string, env: Record<string, string> = {}, answer: (r: HostRequest) => HostAnswer = () => ({ ok: null }), more: Partial<HostOptions> = {}) {
  forgetBinaryVersions() // the cache is per activation; each test is its own
  const seen: Seen = { events: [], requests: [], logs: [], exits: [], mismatches: [] }
  const host = new Host({
    home: h,
    binary: process.execPath,
    args: [fake],
    env: { ...process.env, FAKE_HOME: h, ...env },
    pollMs: 20,
    mismatchPollMs: 100,
    onEvent: (event, payload) => seen.events.push({ event, payload }),
    onRequest: async (r) => (seen.requests.push(r), answer(r)),
    onLog: (t) => seen.logs.push(t),
    onMismatch: (running, bundled) => seen.mismatches.push([running, bundled]),
    onExit: (i) => seen.exits.push(i),
    ...more,
  })
  hosts.push(host)
  return { host, seen }
}

/** A host process started by hand, as another VS Code window would have. */
function serve(h: string, env: Record<string, string> = {}): ChildProcess {
  const c = spawn(process.execPath, [fake], { env: { ...process.env, FAKE_HOME: h, ...env }, stdio: "ignore" })
  kids.push(c)
  return c
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 20))
  }
}

after(async () => {
  for (const h of hosts) await h.stop()
  for (const k of kids) k.kill()
  // Hosts the code under test started detached belong to the test home: stop them with it.
  for (const h of homes) {
    const pid = readInfo(h)?.info.pid
    if (pid) try { process.kill(pid, "SIGTERM") } catch {}
  }
  await new Promise((r) => setTimeout(r, 100))
  for (const h of homes) rmSync(h, { recursive: true, force: true })
})

const rejection = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as InvokeError
  }
  throw new Error("did not reject")
}

test("connects to a host that is running, without starting another", async () => {
  const h = home()
  const server = serve(h)
  await until(() => readInfo(h) !== null)
  const { host, seen } = make(h, {}, undefined, { binary: "/nonexistent/never-spawned", args: [] })
  await host.start()
  assert.deepEqual(await host.invoke("echo", { n: 1 }), { n: 1 })
  assert.equal(host.version, "9.9.9-fake")
  assert.equal(seen.exits.length, 0)
  await host.stop()
  assert.equal(server.exitCode, null, "closing our connection leaves the shared host running")
})

test("starts the bundled host, detached, when none is running", async () => {
  const h = home()
  const { host, seen } = make(h)
  await host.start()
  assert.deepEqual(await host.invoke("echo", "hi"), "hi")
  assert.ok(seen.logs.join("").includes("starting one"))
  const pid = readInfo(h)!.info.pid
  await host.stop()
  process.kill(pid, 0) // still alive after we are gone
  process.kill(pid, "SIGTERM")
})

test("invokes made before ready are queued and answered in order", async () => {
  const h = home()
  const { host } = make(h, { FAKE_READY_DELAY: "300" })
  const started = host.start()
  const a = host.invoke("echo", { n: 1 })
  const b = host.invoke("echo", { n: 2 })
  const c = host.invoke("fail", {})
  await started
  assert.deepEqual(await a, { n: 1 })
  assert.deepEqual(await b, { n: 2 })
  assert.equal((await rejection(c)).value, "nope")
})

test("an unknown command comes back as an error value", async () => {
  const { host } = make(home())
  await host.start()
  assert.equal((await rejection(host.invoke("nothing", {}))).value, "unknown command: nothing")
})

test("events arrive in order, before the result that followed them", async () => {
  const { host, seen } = make(home())
  await host.start()
  const n = 500
  assert.equal(await host.invoke("burst", { n }), n)
  assert.deepEqual(seen.events.map((e) => (e.payload as { seq: number }).seq), Array.from({ length: n }, (_, i) => i))
  assert.ok(seen.events.every((e) => e.event === "core"))
})

test("a line written in two pieces, and a character cut in two, arrive whole", async () => {
  const { host } = make(home())
  await host.start()
  assert.equal(await host.invoke("partial", {}), "in two parts")
  assert.equal(await host.invoke("utf8", {}), "çğ🙂 ünï")
})

test("a line over a megabyte arrives whole", async () => {
  const { host } = make(home())
  await host.start()
  const size = 5 * 1024 * 1024
  assert.equal(((await host.invoke("bigline", { size })) as string).length, size)
})

test("lines that are not protocol are logged and skipped", async () => {
  const { host, seen } = make(home())
  await host.start()
  assert.equal(await host.invoke("garbage", {}), "after garbage")
  assert.ok(seen.logs.some((l) => l.includes("Not protocol")))
})

test("a host request is answered with {re, ok}", async () => {
  const { host, seen } = make(home(), {}, (r) => ({ ok: r.kind === "dialog.open" ? "/picked" : null }))
  await host.start()
  assert.equal(await host.invoke("ask", { kind: "dialog.open", args: { directory: true } }), "/picked")
  assert.equal(seen.requests[0]!.kind, "dialog.open")
})

test("a failing request handler answers {re, err}", async () => {
  const { host } = make(home(), {}, () => {
    throw new Error("boom")
  })
  await host.start()
  assert.deepEqual(await host.invoke("ask", { kind: "notify" }), { err: "boom" })
})

test("two windows share one host and both get a broadcast; results stay with the asker", async () => {
  const h = home()
  // Both start at once: one spawns the host, the other finds it or loses the lock (exit 3).
  const a = make(h)
  const b = make(h)
  await Promise.all([a.host.start(), b.host.start()])
  const results = await Promise.all([a.host.invoke("echo", "for a"), b.host.invoke("echo", "for b")])
  assert.deepEqual(results, ["for a", "for b"])
  assert.equal(await a.host.invoke("broadcast", { hello: 1 }), 2)
  await until(() => a.seen.events.length > 0 && b.seen.events.length > 0)
  assert.deepEqual(a.seen.events, [{ event: "core", payload: { hello: 1 } }])
  assert.deepEqual(b.seen.events, a.seen.events)
  process.kill(readInfo(h)!.info.pid, "SIGTERM")
})

test("a wrong token is refused and nothing is used", async () => {
  const h = home()
  serve(h)
  await until(() => readInfo(h) !== null)
  const file = path.join(h, ".anysola-vscode", "host.json")
  const info = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, JSON.stringify({ ...info, token: "0".repeat(64) }))
  const { host, seen } = make(h, {}, undefined, { binary: "/nonexistent/anysola-code-host", args: [] })
  await assert.rejects(host.start(), /could not start/)
  assert.ok(seen.logs.join("").includes("did not accept"))
})

for (const mode of ["wrong", "none", "skip"]) {
  test(`a host whose challenge has a ${mode} proof is not used`, async () => {
    const h = home()
    serve(h, { FAKE_PROOF: mode, FAKE_PRE: "1" })
    await until(() => readInfo(h) !== null)
    const { host, seen } = make(h, {}, undefined, { binary: "/nonexistent/anysola-code-host", args: [] })
    await assert.rejects(host.start(), /could not start/)
    assert.ok(/did not prove|before proving/.test(seen.logs.join("")), seen.logs.join(""))
    // Nothing it sent before (or with) its failed proof was acted on.
    assert.equal(seen.requests.length, 0)
    assert.equal(seen.events.length, 0)
  })
}

test("a running host of another version is not used; ours starts once it is gone", async () => {
  const h = home()
  const old = serve(h, { FAKE_VERSION: "1.0.0" })
  await until(() => readInfo(h) !== null)
  const { host, seen } = make(h, { FAKE_VERSION: "2.0.0" })
  const started = host.start()
  await until(() => seen.mismatches.length > 0)
  assert.deepEqual(seen.mismatches[0], ["1.0.0", "2.0.0"])
  await new Promise((r) => setTimeout(r, 350))
  assert.equal(seen.mismatches.length, 1, "told once")
  assert.equal(host.alive, true)
  old.kill("SIGTERM") // the other windows closed
  await started
  assert.equal(host.version, "2.0.0")
  assert.equal(await host.invoke("echo", 1), 1)
  process.kill(readInfo(h)!.info.pid, "SIGTERM")
})

test("exit code 3 from our spawn means another window is starting it: keep looking", async () => {
  const h = home()
  // Our binary loses the lock at once; the "other window" gets its host up 400 ms later.
  setTimeout(() => serve(h), 400)
  const { host } = make(h, {}, undefined, { args: [exit3] })
  await host.start()
  assert.equal(await host.invoke("echo", 7), 7)
  process.kill(readInfo(h)!.info.pid, "SIGTERM")
})

test("a binary that dies with another code while we wait is a failure", async () => {
  const h = home()
  const { host } = make(h, { EXIT_CODE: "9" }, undefined, { args: [exit3] })
  await assert.rejects(host.start(), /exited with code 9/)
})

test("a start that finds the lock held (an old agent still exiting) is tried again once the lock is free", async () => {
  const h = home()
  // The old agent: its host.json is gone, its lock still held for a moment.
  const dir = path.join(h, ".anysola-vscode")
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, "host.lock"), "")
  setTimeout(() => rmSync(path.join(dir, "host.lock"), { force: true }), 1500).unref()
  const { host, seen } = make(h, {}, undefined, { spawnWaitMs: 8000 })
  await host.start()
  assert.equal(host.alive, true)
  assert.ok(seen.logs.join("").includes("trying again"), seen.logs.join(""))
  process.kill(readInfo(h)!.info.pid, "SIGTERM")
})

test("a host that never starts is given up on after the wait", async () => {
  const h = home()
  const { host } = make(h, { EXIT_CODE: "3" }, undefined, { args: [exit3], spawnWaitMs: 300 })
  await assert.rejects(host.start(), /did not start in time/)
})

test("the host dying rejects what was in flight; a new connection starts a new host over its stale files", async () => {
  const h = home()
  const first = make(h)
  await first.host.start()
  const pending = first.host.invoke("crash", {})
  const e = await rejection(pending)
  assert.match(String(e.value), /connection .* lost/)
  assert.equal(first.seen.exits.length, 1)
  assert.equal(first.seen.exits[0]!.requested, false)
  assert.equal(first.host.alive, false)
  assert.match(String((await rejection(first.host.invoke("echo", 1))).value), /not running/)
  // host.json and the socket are still there (stale): the reconnect finds nothing alive and spawns.
  assert.ok(existsSync(path.join(h, ".anysola-vscode", "host.json")))
  const second = make(h)
  await second.host.start()
  assert.equal(await second.host.invoke("echo", "again"), "again")
  process.kill(readInfo(h)!.info.pid, "SIGTERM")
})

test("stop closes only our connection", async () => {
  const h = home()
  const { host, seen } = make(h)
  await host.start()
  const pid = readInfo(h)!.info.pid
  await host.stop()
  assert.equal(seen.exits[0]!.requested, true)
  process.kill(pid, 0)
  process.kill(pid, "SIGTERM")
})

test("an exit request from the host is a requested exit", async () => {
  const { host, seen } = make(home())
  await host.start()
  void host.invoke("askexit", {}).catch(() => {})
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(host.alive, true) // the shared host does not exit for one client; we just note it
})

test("LineSplitter: pieces, CRLF, empty lines, an overlong line skipped to its end", () => {
  const s = new LineSplitter(10)
  const lines: string[] = []
  let long = 0
  const push = (b: string) => s.push(Buffer.from(b), (l) => lines.push(l), () => long++)
  push('{"a":')
  push("1}\r\n\n")
  push("x".repeat(30))
  push("y".repeat(30) + "\nshort\n")
  assert.deepEqual(lines, ['{"a":1}', "short"])
  assert.equal(long, 1)
})

test("RestartGate: one automatic restart per window", () => {
  const g = new RestartGate(60_000)
  assert.equal(g.allow(1000), true)
  assert.equal(g.allow(30_000), false)
  assert.equal(g.allow(61_001), true)
})

test("host.json may only name one of our own endpoints", () => {
  const h = "/home/u"
  assert.equal(isOurEndpoint("/home/u/.anysola-vscode/host.sock", h), true)
  assert.equal(isOurEndpoint(path.join(tmpdir(), "anysola-code-0123456789abcdef", "host.sock"), h), true)
  assert.equal(isOurEndpoint("\\\\.\\pipe\\anysola-code-" + "a".repeat(32), h), true)
  assert.equal(isOurEndpoint("/home/u/proj/anysola-code-0123456789abcdef/host.sock", h), false)
  assert.equal(isOurEndpoint("/home/u/proj/fake.sock", h), false)
  assert.equal(isOurEndpoint("\\\\.\\pipe\\evil", h), false)
})
