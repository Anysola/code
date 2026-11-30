import assert from "node:assert/strict"
import { test } from "node:test"

import { joinMentions, mentionFor, mentionOf } from "../src/mentions.ts"

test("a file inside the folder is relative", () => {
  assert.deepEqual(mentionFor("/w", "/w/src/a.ts", false), { text: "@src/a.ts", risk: null, label: "a.ts" })
})

test("a folder ends in a slash", () => {
  assert.equal(mentionFor("/w", "/w/src", true).text, "@src/")
  assert.equal(mentionFor("/w", "/w", true).text, "@./")
})

test("a path with spaces is quoted", () => {
  assert.equal(mentionOf("my dir/a b.ts"), '@"my dir/a b.ts"')
  assert.equal(mentionFor("/w", "/w/my dir/a b.ts", false).text, '@"my dir/a b.ts"')
})

test("outside the folder: absolute and asked about", () => {
  const m = mentionFor("/w", "/etc/hosts", false)
  assert.equal(m.text, "@/etc/hosts")
  assert.equal(m.risk, "outside")
  assert.equal(mentionFor("/w", "/w2/a.ts", false).risk, "outside")
  assert.equal(mentionFor(null, "/x/a.ts", false).risk, "outside")
})

test("key and credentials files inside the folder are asked about", () => {
  assert.equal(mentionFor("/w", "/w/.env", false).risk, "secret")
  assert.equal(mentionFor("/w", "/w/deploy/id_rsa", false).risk, "secret")
})

test("Windows paths", () => {
  assert.equal(mentionFor("C:\\w", "c:\\w\\src\\a.ts", false).text, "@src/a.ts")
  assert.equal(mentionFor("C:\\w", "D:\\x\\a.ts", false).risk, "outside")
})

test("joinMentions drops duplicates, none is null", () => {
  const a = mentionFor("/w", "/w/a.ts", false)
  const b = mentionFor("/w", "/w/b.ts", false)
  assert.equal(joinMentions([a, b, a]), "@a.ts @b.ts")
  assert.equal(joinMentions([]), null)
})

import { hasDotDot, oddPath, unquotable } from "../src/mentions.ts"
import { inSecretDir, isSensitive } from "../src/paths.ts"

test("a link inside the folder that points out is outside, and shown with the real path", () => {
  const m = mentionFor("/w", "/w/link/hosts", false, { path: "/etc/hosts", folder: "/w" })
  assert.equal(m.risk, "outside")
  assert.equal(m.text, "@/etc/hosts")
  const ok = mentionFor("/w", "/w/link/a.ts", false, { path: "/w/real/a.ts", folder: "/w" })
  assert.deepEqual(ok, { text: "@link/a.ts", risk: null, label: "a.ts" })
  // The folder itself is a link: both sides resolved, still inside.
  assert.equal(mentionFor("/w", "/w/a.ts", false, { path: "/data/w/a.ts", folder: "/data/w" }).risk, null)
})

test("a `..` path is outside even when it starts with the folder", () => {
  assert.equal(mentionFor("/w", "/w/a/../../etc/x", false).risk, "outside")
  assert.equal(hasDotDot("/w/a/../b"), true)
  assert.equal(hasDotDot("/w/a..b/c"), false)
})

test("secret folders count, with everything under them", () => {
  for (const f of ["/w/.ssh/config", "/h/.aws/credentials", "/h/.gnupg/x", "/h/.kube/y", "/h/.docker/z", "/h/.azure/a", "/h/.config/gcloud/b.json", "/w/.ssh"])
    assert.equal(inSecretDir(f) && isSensitive(f), true, f)
  assert.equal(inSecretDir("/w/.config/other/a"), false)
  assert.equal(mentionFor("/w", "/w/.ssh/known_hosts", false).risk, "secret")
  assert.equal(mentionFor("/w", "/w/ssh/a", false).risk, null)
})

test("odd paths: backslash off Windows, UNC on Windows", () => {
  assert.equal(oddPath("/w/a\\b", false), true)
  assert.equal(oddPath("/w/a/b", false), false)
  assert.equal(oddPath("\\\\host\\share", true), true)
  assert.equal(oddPath("//host/share", true), true)
  assert.equal(oddPath("/c:/w/a", true), false)
})

test("a quote in the path cannot be mentioned", () => {
  assert.equal(unquotable('/w/a"b.ts'), true)
  assert.equal(unquotable("/w/ab.ts"), false)
})
