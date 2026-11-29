// The extension's own client (src/host.ts) against the real anysola-code-host binary: spawn, handshake over the
// real socket or named pipe, a command, and its host.json accepted (isOurEndpoint). host.test.ts uses a fake host;
// this is the one test of the real pair, and the only one on Windows. ANYSOLA_HOST_BIN names the binary; CI sets
// ANYSOLA_REQUIRE_REAL_HOST=1 so a missing binary fails instead of skipping.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import * as path from "node:path"
import { test } from "node:test"
import { Host, readInfo } from "../src/host.ts"

const binary = process.env.ANYSOLA_HOST_BIN

test("the extension's client starts the real host and runs a command", { skip: !binary && process.env.ANYSOLA_REQUIRE_REAL_HOST !== "1" }, async () => {
  assert.ok(binary, "ANYSOLA_REQUIRE_REAL_HOST=1 but ANYSOLA_HOST_BIN is not set")
  const home = mkdtempSync(path.join(tmpdir(), "anysola-real-"))
  const logs: string[] = []
  const host = new Host({
    home,
    binary: path.resolve(binary),
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local", "share"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      ANYSOLA_HOST_SELFTEST: "1",
    },
    spawnWaitMs: 60_000,
    onEvent: () => {},
    onRequest: async () => ({ ok: null }),
    onLog: (t) => logs.push(t),
    onMismatch: () => {},
    onExit: () => {},
  })
  try {
    await host.start()
    const about = (await host.invoke("about", {})) as { version?: string }
    assert.equal(typeof about.version, "string", JSON.stringify(about))
    assert.ok(readInfo(home), "host.json is one the client accepts")
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)}\n${logs.join("")}`)
  } finally {
    await host.stop()
    const pid = readInfo(home)?.info.pid
    if (pid) {
      try {
        process.kill(pid)
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 1000))
    try {
      rmSync(home, { recursive: true, force: true })
    } catch {}
  }
})
