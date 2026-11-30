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
