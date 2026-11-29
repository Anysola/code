import assert from "node:assert/strict"
import { test } from "node:test"

import { applyPatch, proposedText } from "../src/patch.ts"

const head = "Index: e.ts\n===================================================================\n--- e.ts\n+++ e.ts\n"

test("a one-line edit", () => {
  const patch = head + "@@ -1,2 +1,2 @@\n const x = 0\n-const y = 1\n+const y = 2\n"
  assert.equal(applyPatch("const x = 0\nconst y = 1\n", patch), "const x = 0\nconst y = 2\n")
})

test("a hunk that moved a few lines still fits", () => {
  const patch = head + "@@ -1,2 +1,2 @@\n a\n-b\n+B\n"
  assert.equal(applyPatch("new\nnew\na\nb\nc\n", patch), "new\nnew\na\nB\nc\n")
})

test("a changed file is refused", () => {
  const patch = head + "@@ -1,2 +1,2 @@\n a\n-b\n+B\n"
  assert.equal(applyPatch("x\ny\n", patch), null)
})

test("a new file", () => {
  const patch = head + "@@ -0,0 +1,2 @@\n+one\n+two\n"
  assert.equal(proposedText(null, { file: "n.txt", patch, status: "added" }), "one\ntwo\n")
})

test("two hunks and insertion with no old lines", () => {
  const src = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join("\n") + "\n"
  const patch =
    head +
    "@@ -1,2 +1,2 @@\n l1\n-l2\n+two\n" +
    "@@ -20,0 +21,1 @@\n+extra\n" +
    "@@ -29,2 +30,2 @@\n l29\n-l30\n+thirty\n"
  const out = applyPatch(src, patch)!
  assert.ok(out.startsWith("l1\ntwo\nl3\n"))
  assert.ok(out.includes("l20\nextra\nl21\n"))
  assert.ok(out.endsWith("l29\nthirty\n"))
})

test("CRLF files keep their line endings", () => {
  const patch = head + "@@ -1,2 +1,2 @@\n a\n-b\n+B\n"
  assert.equal(applyPatch("a\r\nb\r\n", patch), "a\r\nB\r\n")
})

test("no newline at the end of the file", () => {
  const patch = head + "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n"
  assert.equal(applyPatch("a\nb", patch), "a\nB")
  const add = head + "@@ -1,1 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n"
  assert.equal(applyPatch("a\nb", add), "a\nb\nc\n")
})

test("a deleted file is empty", () => {
  assert.equal(proposedText("x\n", { file: "x", patch: "", status: "deleted" }), "")
})

test("not a patch", () => {
  assert.equal(applyPatch("a\n", "nothing here"), null)
})

test("a CRLF file with the core's patch, which keeps the \\r on body lines", () => {
  const patch = head + "@@ -1,2 +1,3 @@\n one\r\n+new\r\n two\r\n"
  assert.equal(applyPatch("one\r\ntwo\r\n", patch), "one\r\nnew\r\ntwo\r\n")
})

test("an added file that exists now is stale", () => {
  const patch = head + "@@ -0,0 +1,1 @@\n+x\n"
  assert.equal(proposedText("already\n", { file: "n", patch, status: "added" }), null)
})
