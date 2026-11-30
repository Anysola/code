import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { answerDiagnostics, Learned, locate, TIMING, parseArgs, plain, toItems, type Doc, type Facade, type Raw, type Timing } from "../src/diagnostics.ts"

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex")
const args = (path: string, text: string) => ({ path, sha256: sha(text), length: text.length })

test("arguments are checked strictly", () => {
  const good = { path: "/w/a.ts", sha256: sha("x"), length: 1 }
  assert.deepEqual(parseArgs(good), good)
  for (const bad of [null, [], "x", {}, { ...good, path: "" }, { ...good, path: "a\0b" }, { ...good, sha256: "ABC" }, { ...good, sha256: sha("x").toUpperCase() }, { ...good, length: -1 }, { ...good, length: 1.5 }, { ...good, length: "1" }])
    assert.equal(parseArgs(bad), undefined, JSON.stringify(bad))
})

test("the host's verbatim Windows prefixes are removed", () => {
  assert.equal(plain("\\\\?\\C:\\w\\a.ts"), "C:\\w\\a.ts")
  assert.equal(plain("//?/C:/w/a.ts"), "C:/w/a.ts")
  assert.equal(plain("\\\\?\\UNC\\host\\share\\a.ts"), "\\\\host\\share\\a.ts")
  assert.equal(plain("C:\\w\\a.ts"), "C:\\w\\a.ts")
  assert.equal(plain("/w/a.ts"), "/w/a.ts")
})

// A file system in a map: `links` rewrites a prefix (a symlink, an 8.3 name), everything else is itself.
function fs(real: Record<string, string>, folders: string[], windows = false): Pick<Facade, "windows" | "folders" | "realpath"> {
  return {
    windows,
    folders: () => folders,
    realpath: (p) => {
      for (const [from, to] of Object.entries(real)) if (p === from || p.startsWith(from + "/") || p.startsWith(from + "\\")) return to + p.slice(from.length)
      return p
    },
  }
}

test("a file inside this window's folder is located by its real path, never re-spelled", () => {
  assert.equal(locate("/w/src/a.ts", fs({}, ["/w"])), "/w/src/a.ts")
  // The folder is a link: the real path of both sides decides, and the real path is what comes back.
  assert.equal(locate("/w/src/a.ts", fs({ "/w": "/data/w" }, ["/w"])), "/data/w/src/a.ts")
})

test("outside the folders, a link out, the folder itself, relative and odd paths are unknown", () => {
  const files = fs({ "/w/out": "/etc" }, ["/w"])
  assert.equal(locate("/etc/hosts", files), undefined)
  assert.equal(locate("/w/out/hosts", files), undefined)
  assert.equal(locate("/w", files), undefined)
  assert.equal(locate("/w2/a.ts", files), undefined)
  assert.equal(locate("src/a.ts", files), undefined)
  assert.equal(locate("C:\\w\\a.ts", files), undefined)
  assert.equal(locate("/w/a.ts", fs({}, [])), undefined)
})

test("off Windows a backslash in the path is unknown, whatever the folder", () => {
  assert.equal(locate("/w/link\\host.json", fs({}, ["/w"])), undefined)
  assert.equal(locate("/w/a\\b.ts", fs({}, ["/w"])), undefined)
  // A real path that comes out with a backslash (a link to a name with one) too.
  assert.equal(locate("/w/l.ts", fs({ "/w/l.ts": "/w/x\\y.ts" }, ["/w"])), undefined)
})

test("notebooks and sensitive files are unknown", () => {
  const files = fs({}, ["/w"])
  assert.equal(locate("/w/n.ipynb", files), undefined)
  assert.equal(locate("/w/N.IPYNB", files), undefined)
  for (const p of ["/w/.env", "/w/deploy/id_rsa", "/w/.ssh/config", "/w/secrets.yml", "/w/a/credentials.json"]) assert.equal(locate(p, files), undefined, p)
  // A link inside the folder that leads to a sensitive file or into a secret folder.
  assert.equal(locate("/w/link.ts", fs({ "/w/link.ts": "/w/.env" }, ["/w"])), undefined)
  assert.equal(locate("/w/link/a.ts", fs({ "/w/link": "/w/.ssh" }, ["/w"])), undefined)
})

test("Windows: verbatim prefix, other case and 8.3 names compare as one folder", () => {
  const win = fs({ "C:\\USERS\\ME\\PROJ~1": "C:\\Users\\Me\\Project One" }, ["C:\\USERS\\ME\\PROJ~1"], true)
  assert.equal(locate("\\\\?\\C:\\Users\\Me\\Project One\\src\\a.ts", win), "C:\\Users\\Me\\Project One\\src\\a.ts")
  assert.ok(locate("c:\\users\\me\\project one\\src\\a.ts", win))
  assert.equal(locate("\\\\?\\C:\\Users\\Me\\Other\\a.ts", win), undefined)
  assert.equal(locate("\\\\?\\D:\\Users\\Me\\Project One\\a.ts", win), undefined)
  assert.ok(locate("\\\\?\\UNC\\host\\share\\a.ts", fs({}, ["\\\\host\\share"], true)))
  assert.equal(locate("C:\\w\\a.ts", fs({}, ["C:\\w"], false)), undefined)
})

// The real file system (runs on Windows CI too, where the temp dir may be an 8.3 name and the case may differ).
test("with the real file system: the folder under any spelling, a link out is outside", () => {
  const base = mkdtempSync(join(tmpdir(), "anysola-diag-"))
  try {
    const folder = join(base, "Work Folder")
    const outside = join(base, "outside")
    mkdirSync(join(folder, "src"), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(folder, "src", "a.ts"), "x")
    writeFileSync(join(outside, "b.ts"), "x")
    const windows = process.platform === "win32"
    const real = {
      windows,
      folders: () => [folder],
      realpath: (p: string) => {
        try {
          return realpathSync.native(p)
        } catch {
          return undefined
        }
      },
    }
    const file = realpathSync.native(join(folder, "src", "a.ts"))
    assert.equal(locate(file, real)?.replace(/\\/g, "/").toLowerCase(), file.replace(/\\/g, "/").toLowerCase())
    // What the host's `real_path` gives on Windows, and the same in another case.
    if (windows) {
      assert.ok(locate("\\\\?\\" + file, real))
      assert.ok(locate(file.toUpperCase(), real))
      assert.ok(locate(file.toLowerCase(), real))
    }
    try {
      symlinkSync(outside, join(folder, "link"), "junction")
      assert.equal(locate(realpathSync.native(join(folder, "link", "b.ts")), real), undefined)
    } catch {
      // No right to make a link here: the mapped cases above cover it.
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test("only errors and warnings, 1-based, errors first, capped", () => {
  const raw: Raw[] = [
    { severity: 2, line: 0, character: 0, message: "info" },
    { severity: 3, line: 0, character: 0, message: "hint" },
    { severity: 1, line: 4, character: 1, message: "w", source: "eslint" },
    { severity: 0, line: 9, character: 7, message: "e" },
  ]
  assert.deepEqual(toItems(raw), [
    { line: 10, col: 8, severity: "error", message: "e" },
    { line: 5, col: 2, severity: "warning", message: "w", source: "eslint" },
  ])
  const many: Raw[] = Array.from({ length: 500 }, (_, i) => ({ severity: i === 499 ? 0 : 1, line: i, character: 0, message: "m".repeat(5000) }))
  const items = toItems(many)
  assert.equal(items.length, 200)
  assert.equal(items[0]!.severity, "error")
  assert.equal(items[0]!.message.length, 2000)
})

// A document and a VS Code that tests drive by hand.
const FAST: Timing = { matchMs: 150, updateMs: 250, minWindowMs: 40, slackMs: 20, skipAfter: 2, retryEvery: 10, settleMs: 40, maxExtensions: 3, totalMs: 500, pollMs: 10 }
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function editor(initial: { text: string; dirty?: boolean; loaded?: boolean }) {
  const doc: Doc & { text: string } = { uri: { own: true }, fsPath: "/w/a.ts", text: initial.text, isDirty: initial.dirty ?? false, isClosed: false, languageId: "typescript", getText: () => doc.text }
  const textListeners = new Set<(p: string) => void>()
  const diagListeners = new Set<(p: string[]) => void>()
  let problems: Raw[] = []
  const state = { inTab: false, reads: 0, readFails: false, readWith: undefined as unknown, loaded: initial.loaded ?? true }
  const facade: Facade = {
    windows: false,
    folders: () => ["/w"],
    realpath: (p) => p,
    loaded: () => (state.loaded ? [doc] : []),
    onTextChange: (l) => (textListeners.add(l), { dispose: () => void textListeners.delete(l) }),
    onDiagnostics: (l) => (diagListeners.add(l), { dispose: () => void diagListeners.delete(l) }),
    inTab: () => state.inTab,
    diagnostics: (d) => {
      state.reads++
      state.readWith = d.uri
      if (state.readFails) throw new Error("boom")
      return problems
    },
  }
  return {
    doc,
    state,
    facade,
    textListeners,
    diagListeners,
    setText: (text: string) => {
      doc.text = text
      for (const l of [...textListeners]) l("/w/a.ts")
    },
    /** Sets what VS Code holds now and tells that `/w/a.ts` changed. */
    publish: (list: Raw[], path = "/w/a.ts") => {
      problems = list
      for (const l of [...diagListeners]) l([path])
    },
  }
}
const err = (line = 2): Raw => ({ severity: 0, line, character: 4, message: "bad", source: "ts" })
const ask = (e: ReturnType<typeof editor>, text = "one", memory = new Learned()) => answerDiagnostics(args("/w/a.ts", text), e.facade, FAST, memory)

test("problems after the update, mapped, read through the document's own uri", async () => {
  const e = editor({ text: "one" })
  const answer = ask(e)
  await sleep(20)
  e.publish([err(), { severity: 3, line: 0, character: 0, message: "hint" }])
  assert.deepEqual(await answer, { ok: { diagnostics: [{ line: 3, col: 5, severity: "error", message: "bad", source: "ts" }] } })
  assert.equal(e.state.readWith, e.doc.uri)
  assert.equal(e.textListeners.size, 0, "subscriptions left")
})

test("an update with no problems is unknown, never an empty list", async () => {
  const e = editor({ text: "one" })
  const answer = ask(e)
  await sleep(20)
  e.publish([])
  assert.deepEqual(await answer, { ok: null })
})

test("a fast provider's empty list never decides before a slower provider's error lands", async () => {
  const m = new Learned()
  m.hit("typescript|false", 120)
  const e = editor({ text: "one" })
  const answer = ask(e, "one", m)
  await sleep(15)
  e.publish([]) // ESLint-like, fast
  await sleep(120)
  e.publish([err(4)]) // TypeScript-like, slow
  const got = await answer
  assert.deepEqual(got, { ok: { diagnostics: [{ line: 5, col: 5, severity: "error", message: "bad", source: "ts" }] } })
})

test("a fast empty list with nothing slower is unknown, and only after the whole learned window", async () => {
  const m = new Learned()
  m.hit("typescript|false", 100) // window = 220
  const e = editor({ text: "one" })
  const started = Date.now()
  const answer = ask(e, "one", m)
  await sleep(10)
  e.publish([])
  assert.deepEqual(await answer, { ok: null })
  assert.ok(Date.now() - started >= 200, `answered at ${Date.now() - started} ms`)
})

test("a fast provider's empty list, then a slow error: unknown the first time, the bucket learns, the next edit returns the error", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10) // a fast provider seen before: window 40
  const e = editor({ text: "one" })
  const first = ask(e, "one", m)
  await sleep(10)
  e.publish([]) // the fast one
  await sleep(60)
  e.publish([err(6)]) // the slow one, after the wait (still the same burst of updates)
  assert.deepEqual(await first, { ok: null }, "never a false clean, and never a late guess")
  await sleep(200) // the passive listener runs to updateMs from the match, then teaches the bucket
  assert.ok(m.wait("typescript|false", FAST) >= 120, `window ${m.wait("typescript|false", FAST)}`)
  const second = ask(e, "one", m)
  await sleep(10)
  e.publish([])
  await sleep(60)
  e.publish([err(6)])
  assert.deepEqual(await second, { ok: { diagnostics: [{ line: 7, col: 5, severity: "error", message: "bad", source: "ts" }] } })
})

test("a newer request for the same document replaces the older passive listener", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10) // a short window: the answer comes before the passive listener ends
  const e = editor({ text: "one" })
  const first = ask(e, "one", m)
  await sleep(10)
  e.publish([err()])
  await first
  const before = e.diagListeners.size
  assert.ok(before >= 1, "the passive listener is still there")
  const second = ask(e, "one", m)
  await sleep(10)
  assert.equal(e.diagListeners.size, before + 1, "the request's own listener plus ONE passive listener (the older one ended)")
  e.publish([err()])
  await second
  await sleep(300)
  assert.equal(e.diagListeners.size, 0, "listeners removed at updateMs")
})

test("the file reloads after the request: the update must come after the new text", async () => {
  const e = editor({ text: "old" })
  const answer = ask(e, "new")
  await sleep(20)
  e.publish([err(0)]) // the old text's: not counted
  await sleep(20)
  e.setText("new")
  await sleep(20)
  e.publish([err(7)])
  assert.deepEqual(await answer, { ok: { diagnostics: [{ line: 8, col: 5, severity: "error", message: "bad", source: "ts" }] } })
})

test("a second provider that lands within the settle time is read too", async () => {
  const e = editor({ text: "one" })
  const answer = ask(e)
  await sleep(20)
  e.publish([err(1)])
  await sleep(25)
  e.publish([err(1), { severity: 1, line: 5, character: 0, message: "lint", source: "eslint" }])
  const got = await answer
  assert.ok("diagnostics" in (got.ok ?? {}) && (got.ok as { diagnostics: unknown[] }).diagnostics.length === 2, JSON.stringify(got))
})

test("no update is unknown, never clean", async () => {
  assert.deepEqual(await ask(editor({ text: "one" })), { ok: null })
})

test("an update for another file does not count", async () => {
  const e = editor({ text: "one" })
  const answer = ask(e)
  await sleep(20)
  e.publish([err()], "/w/b.ts")
  assert.deepEqual(await answer, { ok: null })
})

test("a document that never shows the written text, or the same length with other bytes, is unknown", async () => {
  const e = editor({ text: "something else" })
  const answer = ask(e)
  await sleep(20)
  e.publish([])
  assert.deepEqual(await answer, { ok: null })
  assert.deepEqual(await ask(editor({ text: "two" })), { ok: null })
})

test("a dirty document is unknown at once, and one that becomes dirty is too", async () => {
  assert.deepEqual(await ask(editor({ text: "one", dirty: true })), { ok: null })
  const e = editor({ text: "one" })
  const answer = ask(e)
  await sleep(20)
  e.publish([])
  e.doc.isDirty = true
  assert.deepEqual(await answer, { ok: null })
})

test("a file that is not loaded is unknown at once: nothing is opened, nothing read", async () => {
  const e = editor({ text: "one", loaded: false })
  const started = Date.now()
  assert.deepEqual(await ask(e), { ok: null })
  assert.ok(Date.now() - started < 50)
  assert.equal(e.state.reads, 0)
  // The facade has no way to open a document at all (see `Facade`); another window's file, a bad request and a notebook too.
  const f = editor({ text: "one" })
  assert.deepEqual(await answerDiagnostics(args("/elsewhere/a.ts", "one"), f.facade, FAST, new Learned()), { ok: null })
  assert.deepEqual(await answerDiagnostics({ path: "/w/a.ts" }, f.facade, FAST, new Learned()), { ok: null })
  assert.deepEqual(await answerDiagnostics(args("/w/n.ipynb", "one"), f.facade, FAST, new Learned()), { ok: null })
  assert.equal(f.state.reads, 0)
})

test("a loaded document is found by real path, not by name", async () => {
  const e = editor({ text: "one" })
  // Another document with the same name elsewhere is not it.
  e.doc.fsPath = "/other/a.ts"
  assert.deepEqual(await ask(e), { ok: null })
  // A link: the loaded document's path resolves to the requested real file.
  const f = editor({ text: "one" })
  f.doc.fsPath = "/w/link.ts"
  const linked: Facade = { ...f.facade, realpath: (p) => (p === "/w/link.ts" ? "/w/a.ts" : p) }
  const answer = answerDiagnostics(args("/w/a.ts", "one"), linked, FAST, new Learned())
  await sleep(20)
  f.publish([err()], "/w/link.ts")
  assert.deepEqual(await answer, { ok: { diagnostics: [{ line: 3, col: 5, severity: "error", message: "bad", source: "ts" }] } })
})

test("a failing read is unknown", async () => {
  const f = editor({ text: "one" })
  f.state.readFails = true
  const answer = ask(f)
  await sleep(20)
  f.publish([err()])
  assert.deepEqual(await answer, { ok: null })
  assert.equal(f.textListeners.size, 0, "subscriptions left")
})

// The verified escape: a symlink `link` -> a folder outside the workspace, and a regular file whose NAME is `link\host.json`.
test("regression: a file named with a backslash never reaches a link's target (Linux)", { skip: process.platform === "win32" }, async () => {
  const base = mkdtempSync(join(tmpdir(), "anysola-diag-"))
  try {
    const folder = join(base, "proj")
    const secret = join(base, ".anysola-vscode")
    mkdirSync(folder)
    mkdirSync(secret)
    writeFileSync(join(secret, "host.json"), '{"token":"x"}')
    symlinkSync(secret, join(folder, "link"), "dir")
    const odd = join(folder, "link\\host.json")
    writeFileSync(odd, '{"token":"x"}')
    const reads: string[] = []
    const real = (p: string) => {
      try {
        return realpathSync.native(p)
      } catch {
        return undefined
      }
    }
    const loaded = (fsPath: string): Doc => ({ uri: { fsPath }, fsPath, isDirty: false, isClosed: false, languageId: "json", getText: () => '{"token":"x"}' })
    const facade: Facade = {
      windows: false,
      folders: () => [folder],
      realpath: real,
      // Both the secret file and the odd file are "loaded": neither may be consulted.
      loaded: () => [loaded(join(secret, "host.json")), loaded(odd)],
      onTextChange: () => ({ dispose() {} }),
      onDiagnostics: () => ({ dispose() {} }),
      inTab: () => false,
      diagnostics: (d) => (reads.push(d.fsPath), []),
    }
    const text = '{"token":"x"}'
    assert.equal(locate(odd, facade), undefined)
    assert.deepEqual(await answerDiagnostics(args(odd, text), facade, FAST, new Learned()), { ok: null })
    assert.deepEqual(await answerDiagnostics(args(join(folder, "link", "host.json"), text), facade, FAST, new Learned()), { ok: null })
    assert.deepEqual(reads, [])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test("a bucket's wait is learned: twice the upper median of the last 8, plus slack, between the floor and the cap", () => {
  const m = new Learned()
  assert.equal(m.wait("ts|false", FAST), 250, "no history: the full wait")
  m.hit("ts|false", 10)
  assert.equal(m.wait("ts|false", FAST), 40, "floor")
  m.hit("ts|false", 60)
  assert.equal(m.wait("ts|false", FAST), 140)
  m.hit("ts|false", 900)
  assert.equal(m.wait("ts|false", FAST), 140, "one slow outlier among three does not decide: the upper median")
  m.hit("ts|false", 900)
  m.hit("ts|false", 900)
  assert.equal(m.wait("ts|false", FAST), 250, "a consistently slow provider raises it to the cap")
  for (let i = 0; i < 8; i++) m.hit("ts|false", 10)
  assert.equal(m.wait("ts|false", FAST), 40, "only the last 8 count")
})

test("in a tab and not in a tab are separate buckets", () => {
  const m = new Learned()
  m.hit("typescript|true", 10)
  assert.equal(m.wait("typescript|true", FAST), 40)
  assert.equal(m.wait("typescript|false", FAST), 250)
  m.miss("typescript|false")
  m.miss("typescript|false")
  assert.equal(m.wait("typescript|false", FAST), 0, "skipped after two misses")
  assert.equal(m.wait("typescript|true", FAST), 40, "the other bucket is untouched")
})

test("a bucket that never saw an update is skipped after 2 misses, and waits for real on every 10th request", () => {
  const m = new Learned()
  m.miss("k")
  assert.equal(m.wait("k", FAST), 250)
  m.miss("k")
  const waits = Array.from({ length: 20 }, () => m.wait("k", FAST))
  assert.deepEqual(waits.map((w) => w > 0), Array.from({ length: 20 }, (_, i) => (i + 1) % 10 === 0))
  // An update found on a retry ends the skipping.
  m.hit("k", 30)
  assert.equal(m.wait("k", FAST), 80)
  m.miss("k")
  assert.equal(m.wait("k", FAST), 80, "a bucket with history is never skipped")
})

test("empty to empty waits only the learned window and stays unknown, never clean", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10)
  const e = editor({ text: "one" })
  const started = Date.now()
  assert.deepEqual(await answerDiagnostics(args("/w/a.ts", "one"), e.facade, FAST, m), { ok: null })
  assert.ok(Date.now() - started < 150, `waited ${Date.now() - started} ms`)
})

test("the flow learns, then skips: two misses, then no wait at all", async () => {
  const m = new Learned()
  for (let i = 0; i < 2; i++) {
    const e = editor({ text: "one" })
    assert.deepEqual(await answerDiagnostics(args("/w/a.ts", "one"), e.facade, FAST, m), { ok: null })
  }
  const e = editor({ text: "one" })
  const started = Date.now()
  assert.deepEqual(await answerDiagnostics(args("/w/a.ts", "one"), e.facade, FAST, m), { ok: null })
  assert.ok(Date.now() - started < 60, "skipped")
  // The text and dirty checks still come first: a skipped bucket never reads Problems.
  assert.equal(e.state.reads, 0)
})

test("an update teaches the bucket its latency, keyed by the document's language and tab", async () => {
  const m = new Learned()
  const e = editor({ text: "one" })
  e.state.inTab = true
  const answer = answerDiagnostics(args("/w/a.ts", "one"), e.facade, FAST, m)
  await sleep(30)
  e.publish([err()])
  assert.equal((await answer).ok !== null, true)
  await sleep(250) // the passive listener ends at updateMs from the match
  assert.ok(m.wait("typescript|true", FAST) < 250)
  assert.equal(m.wait("typescript|false", FAST), 250)
})

test("a burst of edits to one file: every request but the last still teaches the bucket", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10) // a short window, so each answer comes quickly
  const e = editor({ text: "one" })
  for (let i = 0; i < 3; i++) {
    const answer = ask(e, "one", m)
    await sleep(25)
    e.publish([err(i)])
    await answer
  }
  // The third request's listener is still running; the first two were replaced and recorded what they saw.
  assert.equal(m.observed("typescript|false").length, 3, JSON.stringify(m.observed("typescript|false")))
  await sleep(300)
  assert.equal(m.observed("typescript|false").length, 4, "and the third on its own end")
})

test("a slow second provider after a fast one is learned, and the next edit returns both", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10) // window 40
  const e = editor({ text: "one" })
  const warn: Raw = { severity: 1, line: 0, character: 0, message: "lint", source: "eslint" }
  const first = ask(e, "one", m)
  await sleep(10)
  e.publish([warn]) // ESLint, fast
  await sleep(170)
  e.publish([warn, err(3)]) // TypeScript, after the wait: much later than the quiet gap rule would allow
  const got = await first
  assert.ok(got.ok === null || (got.ok.diagnostics.length === 1 && got.ok.diagnostics[0]!.source === "eslint"), JSON.stringify(got))
  await sleep(120)
  assert.ok(Math.max(...m.observed("typescript|false")) >= 150, JSON.stringify(m.observed("typescript|false")))
  const second = ask(e, "one", m)
  await sleep(10)
  e.publish([warn])
  await sleep(170)
  e.publish([warn, err(3)])
  const both = await second
  assert.ok(both.ok !== null && both.ok.diagnostics.length === 2, JSON.stringify(both))
})

test("one unrelated late update among seven normal ones leaves the window near 3x the normal time", () => {
  const m = new Learned()
  for (let i = 0; i < 7; i++) m.hit("k", 300)
  m.hit("k", 2400)
  assert.equal(m.wait("k", TIMING), 900)
})

test("an update after the text changed is not recorded", async () => {
  const m = new Learned()
  m.hit("typescript|false", 10)
  const e = editor({ text: "one" })
  const answer = ask(e, "one", m)
  await sleep(15)
  e.publish([err()])
  await answer
  e.setText("a newer edit") // the agent's next write, or the user typing
  await sleep(20)
  e.publish([err()])
  await sleep(250)
  const seen = m.observed("typescript|false")
  assert.equal(seen.length, 2)
  assert.ok(seen[1]! < 60, `recorded ${seen[1]} ms`)
})
