// The shared anysola-code-host process and the line protocol over its local socket / named pipe
// (briefs-vscode/PROTOCOL.md, B2-shared-host.md). One host serves every VS Code window of the user.
// No `vscode` import: node's test runner drives this file against test/fake-host.mjs.

import { execFile, spawn } from "node:child_process"
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync } from "node:fs"
import * as net from "node:net"
import { tmpdir } from "node:os"
import * as path from "node:path"

/** The host protocol this extension speaks (vscode/PROTOCOL.md). */
export const PROTOCOL = 2

/** HMAC-SHA256 keyed with the token over `who:nonce`: how each side proves it knows the token. */
export function proofOf(token: string, who: "host" | "client", nonce: string): Buffer {
  return createHmac("sha256", token).update(`${who}:${nonce}`).digest()
}

/** A line longer than this is dropped (and logged) instead of buffered without end. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024

/** A command's failure, carrying the `err` value as the host sent it (a string for most). */
export class InvokeError extends Error {
  value: unknown
  constructor(value: unknown) {
    super(typeof value === "string" ? value : "The command failed.")
    this.value = value
  }
}

/**
 * Splits a byte stream into UTF-8 lines. It cuts on the 0x0A byte before decoding, so a
 * character split across two chunks is whole again when the line is decoded; a line is
 * collected as a list of chunks, so a megabyte of it costs one copy, not one per chunk.
 */
export class LineSplitter {
  #chunks: Buffer[] = []
  #size = 0
  #skipping = false
  #max: number

  constructor(max = MAX_LINE_BYTES) {
    this.#max = max
  }

  push(chunk: Buffer, onLine: (line: string) => void, onTooLong: () => void): void {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(0x0a, start)
      const piece = chunk.subarray(start, end < 0 ? chunk.length : end)
      if (!this.#skipping) {
        this.#chunks.push(piece)
        this.#size += piece.length
        if (this.#size > this.#max) {
          this.#chunks = []
          this.#size = 0
          this.#skipping = true
          onTooLong()
        }
      }
      if (end < 0) return
      if (this.#skipping) {
        this.#skipping = false
      } else {
        const line = Buffer.concat(this.#chunks, this.#size).toString("utf8").replace(/\r$/, "")
        this.#chunks = []
        this.#size = 0
        if (line.length > 0) onLine(line)
      }
      start = end + 1
    }
  }
}

export type HostRequest = { req: number; kind: string; args: unknown }
export type HostAnswer = { ok: unknown } | { err: string }

/** `~/.anysola-vscode/host.json`, written by the host once it is listening. */
export type HostInfo = { protocol: number; version: string; pid: number; endpoint: string; token: string }

export interface HostOptions {
  /** The user's home: the host's folder is `<home>/.anysola-vscode`. */
  home: string
  /** The bundled host, started detached when none is running. */
  binary: string
  /** For tests: the extension starts the binary with no arguments. */
  args?: string[]
  env?: NodeJS.ProcessEnv
  /** After `hello`, how long to wait for `ready`. */
  readyTimeoutMs?: number
  /** How long to look for a host we started (or another window is starting). */
  spawnWaitMs?: number
  /** How often a running host is looked for after a spawn. */
  pollMs?: number
  /** How often to look again while a running host has another version. */
  mismatchPollMs?: number
  /** Every `{event, payload}` line except `ready`, in the order the host wrote them. */
  onEvent(event: string, payload: unknown): void
  /** Rust needs VS Code (a dialog, a link). Must not throw; failures are `{err}`. */
  onRequest(request: HostRequest): Promise<HostAnswer>
  /** Host stderr is in its own log file; this is our own notes. */
  onLog(text: string): void
  /** A running host is not the bundled version: tell the user once; we wait for it to go. */
  onMismatch(running: string, bundled: string): void
  /** The connection is gone. `requested`: we closed it, or the host asked to exit. */
  onExit(info: { requested: boolean; message: string }): void
}

type Waiting = { resolve(value: unknown): void; reject(reason: unknown): void }

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))

export function infoPath(home: string): string {
  return path.join(home, ".anysola-vscode", "host.json")
}

/**
 * Where a host of ours listens: `<home>/.anysola-vscode/host.sock`, a `host.sock` in a private
 * temp folder `anysola-code-<16 hex>` (a long home path), or the pipe `\\.\pipe\anysola-code-<32 hex>`.
 */
export function isOurEndpoint(endpoint: string, home: string): boolean {
  if (/^\\\\\.\\pipe\\anysola-code-[0-9a-f]{32}$/i.test(endpoint)) return true
  if (endpoint === path.join(home, ".anysola-vscode", "host.sock")) return true
  const dir = path.dirname(endpoint)
  return (
    path.basename(endpoint) === "host.sock" &&
    /^anysola-code-[0-9a-f]{16}$/.test(path.basename(dir)) &&
    path.dirname(dir) === tmpdir()
  )
}

/** The file's content as text (to tell one host from the next) and parsed; null when unusable. */
export function readInfo(home: string): { raw: string; info: HostInfo } | null {
  try {
    const raw = readFileSync(infoPath(home), "utf8")
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== "object") return null
    const i = v as Record<string, unknown>
    if (typeof i.endpoint !== "string" || typeof i.token !== "string" || typeof i.version !== "string") return null
    if (typeof i.protocol !== "number") return null
    // Ours always writes 64 hex and one of its own endpoints: anything else was not written by a
    // host of ours (a rewritten host.json must not point a window at someone else's socket).
    if (!/^[0-9a-f]{64}$/i.test(i.token)) return null
    if (!isOurEndpoint(i.endpoint, home)) return null
    return { raw, info: { protocol: i.protocol, version: i.version, pid: Number(i.pid) || 0, endpoint: i.endpoint, token: i.token } }
  } catch {
    return null
  }
}

let bundledVersion = new Map<string, Promise<string | null>>()

/** `<binary> --version`, once per binary per activation. null when it cannot be told. */
export function binaryVersion(binary: string, args: string[] = [], env?: NodeJS.ProcessEnv): Promise<string | null> {
  const key = `${binary}\0${args.join("\0")}`
  let got = bundledVersion.get(key)
  if (!got) {
    got = new Promise((ok) =>
      execFile(binary, [...args, "--version"], { timeout: 10_000, windowsHide: true, env: env ?? process.env }, (e, out) => {
        const v = String(out).trim().split(/\s+/).pop()
        ok(e || !v ? null : v)
      })
    )
    bundledVersion.set(key, got)
  }
  return got
}

export function forgetBinaryVersions(): void {
  bundledVersion = new Map()
}

export class Host {
  #opts: HostOptions
  #socket: net.Socket | null = null
  #state: "new" | "starting" | "ready" | "gone" = "new"
  #next = 1
  #waiting = new Map<number, Waiting>()
  /** Invokes made before `ready`, in order. */
  #queue: { id: number; cmd: string; args: unknown }[] = []
  #splitter = new LineSplitter()
  #stopping = false
  #exitAsked = false
  #cancelled = false
  #wake: (() => void) | null = null
  #ready!: Promise<void>
  #readyOk!: () => void
  #readyFail!: (e: Error) => void
  #closed!: Promise<void>
  #closedOk!: () => void
  #onReady: ((ok: boolean) => void) | null = null
  /** The handshake in flight: `ready` must carry HMAC-SHA256(token, nonce). */
  /** The handshake in flight: the token, our nonce, and whether the host has proved itself. */
  #hello: { token: string; nonce: string; proved: boolean } | null = null
  /** The stderr pipes of the agents this window started, let go once one is ready. */
  #stderrs: (NodeJS.ReadableStream & { destroy?: () => void } | null)[] = []
  version: string | null = null

  constructor(opts: HostOptions) {
    this.#opts = opts
    this.#ready = new Promise((ok, fail) => {
      this.#readyOk = ok
      this.#readyFail = fail
    })
    // Whoever awaits `ready` sees a failure; nobody else gets an unhandled rejection.
    this.#ready.catch(() => {})
    this.#closed = new Promise((ok) => (this.#closedOk = ok))
  }

  get ready(): Promise<void> {
    return this.#ready
  }

  get alive(): boolean {
    return this.#state === "starting" || this.#state === "ready"
  }

  /** Connects to the running host, starting it first when there is none. */
  start(): Promise<void> {
    if (this.#state !== "new") return this.#ready
    this.#state = "starting"
    this.#discover().catch((e: Error) => this.#finish(e.message))
    return this.#ready
  }

  /** Runs a command in the host. Queued until `ready`; rejects with an `InvokeError`. */
  invoke(cmd: string, args: unknown): Promise<unknown> {
    if (!this.alive) return Promise.reject(new InvokeError("Anysola Code is not running."))
    const id = this.#next++
    const result = new Promise<unknown>((resolve, reject) => this.#waiting.set(id, { resolve, reject }))
    if (this.#state === "ready") this.#send({ id, cmd, args })
    else this.#queue.push({ id, cmd, args })
    return result
  }

  /** Window closed: only our connection ends. The host is shared and ends itself when idle. */
  async stop(): Promise<void> {
    if (this.#state === "gone") return
    this.#stopping = true
    this.#cancelled = true
    this.#wake?.()
    this.#socket?.destroy()
    this.#finish("The agent closed.")
  }

  #over(): boolean {
    return this.#cancelled || (this.#state as string) === "gone"
  }

  async #discover(): Promise<void> {
    const o = this.#opts
    const poll = o.pollMs ?? 100
    const bundled = await binaryVersion(o.binary, o.args, o.env)
    if (bundled === null) o.onLog("Could not read the bundled agent's version; not comparing versions.\n")
    let spawned = false
    let deadline = 0
    let warned = false
    let child: { code: number | null; stderr: string } | null = null
    let spawnedAt = 0
    for (;;) {
      if (this.#over()) return
      const found = readInfo(o.home)
      if (found) {
        if (bundled !== null && found.info.version !== bundled) {
          // A host of another version: it is not ours to stop (other windows use it).
          if (await this.#alive(found.info)) {
            if (!warned) o.onMismatch(found.info.version, bundled)
            warned = true
            await this.#waitForChange(found.raw)
            spawned = false
            continue
          }
        } else if (await this.#connect(found.info)) {
          return
        }
      }
      if (this.#over()) return
      if (!spawned) {
        o.onLog("No agent is running; starting one.\n")
        child = this.#spawn()
        spawnedAt = Date.now()
        spawned = true
        deadline = Date.now() + (o.spawnWaitMs ?? 20_000)
      } else if (Date.now() > deadline) {
        throw new Error("The agent did not start in time.")
      } else if (child && child.code !== null && child.code !== 3 && child.code !== 0) {
        const said = child.stderr.trim().split("\n")[0]
        throw new Error(`The agent exited with code ${child.code} while starting.${said ? ` ${said}` : ""}`)
      } else if (child && child.code === 3 && !found && Date.now() - spawnedAt >= 1000) {
        // Another host held the lock (one still running its exit path, as after an update, or
        // one starting for another window) and no host.json is up: try again until the deadline.
        o.onLog("Another agent still holds the lock; trying again.\n")
        child = this.#spawn()
        spawnedAt = Date.now()
      }
      await sleep(poll)
    }
  }

  /** The detached host. Exit code 3 means another window got the lock first: keep looking. */
  #spawn(): { code: number | null; stderr: string } {
    const o = this.#opts
    const state: { code: number | null; stderr: string } = { code: null, stderr: "" }
    // stderr is read until the agent is up: a loader error (a missing library, a too-old glibc)
    // or a refusal at start (exit 4, 5) is only ever written there. The agent moves its own
    // stderr to its log file before it serves, so the pipe is let go once it is ready.
    const child = spawn(o.binary, o.args ?? [], {
      cwd: o.home,
      env: o.env ?? process.env,
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    })
    child.stderr?.on("data", (d: Buffer) => {
      if (state.stderr.length < 8192) state.stderr += d.toString("utf8").slice(0, 8192 - state.stderr.length)
    })
    child.stderr?.on("error", () => {})
    this.#stderrs.push(child.stderr)
    child.on("error", (e) => this.#finish(`The agent could not start: ${e.message}`))
    child.on("exit", (code, signal) => {
      state.code = code ?? (signal ? 1 : 0)
      if (state.code !== 0 && state.code !== 3 && state.stderr.trim()) o.onLog(`The agent said: ${state.stderr.trim()}\n`)
    })
    child.unref()
    ;(child.stderr as unknown as { unref?: () => void } | null)?.unref?.()
    return state
  }


  async #waitForChange(raw: string): Promise<void> {
    const every = this.#opts.mismatchPollMs ?? 10_000
    while (!this.#cancelled) {
      await new Promise<void>((ok) => {
        const t = setTimeout(ok, every)
        this.#wake = () => {
          clearTimeout(t)
          ok()
        }
      })
      this.#wake = null
      if (readInfo(this.#opts.home)?.raw !== raw) return
    }
  }

  /** Whether something answers at the endpoint (a host file can outlive a crashed host). */
  #alive(info: HostInfo): Promise<boolean> {
    // The process host.json names must be running: a listener someone else put on a stale
    // endpoint does not keep this window waiting.
    if (info.pid > 0) {
      try {
        process.kill(info.pid, 0)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") return Promise.resolve(false)
      }
    }
    return new Promise((ok) => {
      const s = net.connect(info.endpoint)
      const done = (v: boolean) => {
        s.destroy()
        ok(v)
      }
      s.once("connect", () => done(true))
      s.once("error", () => done(false))
      s.setTimeout(2000, () => done(false))
    })
  }

  /** Connects, says hello, waits for `ready`. False: nothing usable here (try again or spawn). */
  async #connect(info: HostInfo): Promise<boolean> {
    const socket = await new Promise<net.Socket | null>((ok) => {
      const s = net.connect(info.endpoint)
      s.once("connect", () => ok(s))
      s.once("error", () => ok(null))
    })
    if (!socket) return false
    if (this.#cancelled) {
      socket.destroy()
      return true
    }
    this.#socket = socket
    socket.on("error", () => {})
    socket.on("data", (chunk: Buffer) => this.#data(chunk))
    socket.on("close", () => {
      // During the handshake `#connect` is waiting on this close itself.
      if (this.#state === "starting") return
      this.#finish(this.#stopping || this.#exitAsked ? "The agent closed." : "The connection to the agent was lost.")
    })
    const ready = new Promise<boolean>((ok) => {
      this.#onReady = ok
      socket.once("close", () => ok(false))
      setTimeout(() => ok(false), this.#opts.readyTimeoutMs ?? 5000).unref()
    })
    // The token never goes over the connection: each side proves it knows it over the other's
    // nonce (vscode/PROTOCOL.md "Handshake").
    const nonce = randomBytes(32).toString("hex")
    this.#hello = { token: info.token, nonce, proved: false }
    socket.write(JSON.stringify({ hello: { protocol: PROTOCOL, nonce } }) + "\n")
    const got = await ready
    this.#onReady = null
    this.#hello = null
    if (got) return true
    // Refused (a bad token closes the connection) or silent.
    this.#opts.onLog("The agent did not accept the connection.\n")
    this.#socket = null
    this.#splitter = new LineSplitter()
    socket.removeAllListeners("close")
    socket.destroy()
    return false
  }

  #send(message: unknown): void {
    const s = this.#socket
    if (!s || s.destroyed || !s.writable) return
    s.write(JSON.stringify(message) + "\n")
  }

  #data(chunk: Buffer): void {
    this.#splitter.push(
      chunk,
      (line) => this.#line(line),
      () => this.#opts.onLog(`A line from the agent was over ${MAX_LINE_BYTES} bytes and was dropped.\n`)
    )
  }

  #line(line: string): void {
    let m: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object")
      m = parsed as Record<string, unknown>
    } catch {
      this.#opts.onLog(`Not protocol: ${line.slice(0, 200)}\n`)
      return
    }
    // Nothing is taken from whoever answers until it has proved it knows the token.
    if (this.#state !== "ready") {
      if (m.event === "challenge") this.#challenge(m.payload)
      else if (m.event === "ready") this.#ready_(m.payload)
      return
    }
    if (typeof m.event === "string") {
      if (m.event === "ready") return
      this.#opts.onEvent(m.event, m.payload)
    } else if (typeof m.id === "number" && ("ok" in m || "err" in m)) {
      const waiting = this.#waiting.get(m.id)
      if (!waiting) return
      this.#waiting.delete(m.id)
      if ("err" in m) waiting.reject(new InvokeError(m.err))
      else waiting.resolve(m.ok)
    } else if (typeof m.req === "number" && typeof m.kind === "string") {
      const req = m.req
      if (m.kind === "exit") {
        this.#exitAsked = true
        return
      }
      this.#opts
        .onRequest({ req, kind: m.kind, args: m.args })
        .then(
          (answer) => answer,
          (e: unknown) => ({ err: e instanceof Error ? e.message : String(e) }) as HostAnswer
        )
        .then((answer) => this.#send({ re: req, ...answer }))
    }
  }

  /** Drops a host that did not prove itself: nothing it sends after this is read. */
  #refuse(why: string): void {
    this.#opts.onLog(why)
    this.#socket?.destroy()
    this.#onReady?.(false)
  }

  #challenge(payload: unknown): void {
    const h = this.#hello
    if (this.#state !== "starting" || !h || h.proved) return
    const p = (payload ?? {}) as { protocol?: unknown; proof?: unknown; nonce?: unknown }
    // Whoever answers must know the token (a host of ours, not another user's process on the
    // path) before anything it says, its protocol included, is acted on.
    const want = proofOf(h.token, "host", h.nonce)
    const got = typeof p.proof === "string" && /^[0-9a-f]{64}$/i.test(p.proof) ? Buffer.from(p.proof, "hex") : null
    if (!got || got.length !== want.length || !timingSafeEqual(got, want)) {
      return this.#refuse("The agent did not prove it is ours; not using it.\n")
    }
    if (p.protocol !== PROTOCOL) {
      this.#opts.onLog(`The agent speaks protocol ${String(p.protocol)}, this extension speaks ${PROTOCOL}.\n`)
      this.#socket?.destroy()
      this.#finish("The agent does not match this version of the extension.")
      return
    }
    if (typeof p.nonce !== "string" || !/^[0-9a-f]{64}$/i.test(p.nonce)) {
      return this.#refuse("The agent's challenge was malformed; not using it.\n")
    }
    h.proved = true
    this.#send({ auth: { proof: proofOf(h.token, "client", p.nonce).toString("hex") } })
  }

  #ready_(payload: unknown): void {
    if (this.#state !== "starting") return
    if (!this.#hello?.proved) return this.#refuse("The agent said ready before proving it is ours; not using it.\n")
    const p = (payload ?? {}) as { version?: unknown; protocol?: unknown }
    if (p.protocol !== PROTOCOL) {
      this.#opts.onLog(`The agent speaks protocol ${String(p.protocol)}, this extension speaks ${PROTOCOL}.\n`)
      this.#socket?.destroy()
      this.#finish("The agent does not match this version of the extension.")
      return
    }
    this.version = typeof p.version === "string" ? p.version : null
    for (const e of this.#stderrs.splice(0)) e?.destroy?.()
    this.#state = "ready"
    this.#onReady?.(true)
    this.#readyOk()
    // Same order they were asked in.
    for (const q of this.#queue.splice(0)) this.#send(q)
  }

  #finish(message: string): void {
    if (this.#state === "gone") return
    this.#state = "gone"
    const requested = this.#stopping || this.#exitAsked
    for (const w of this.#waiting.values()) w.reject(new InvokeError(message))
    this.#waiting.clear()
    this.#queue = []
    this.#readyFail(new Error(message))
    this.#closedOk()
    this.#opts.onExit({ requested, message })
  }
}

/** At most one automatic restart per window of time. */
export class RestartGate {
  #last = -Infinity
  #every: number
  constructor(everyMs = 60_000) {
    this.#every = everyMs
  }
  allow(now: number): boolean {
    if (now - this.#last < this.#every) return false
    this.#last = now
    return true
  }
}
