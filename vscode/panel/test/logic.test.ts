import assert from "node:assert/strict"
import { test } from "node:test"

import { applyDraft, formValue, mentionAt, mentionOf } from "../src/logic.ts"

test("a mention goes in at the caret and never replaces the text", () => {
  const r = applyDraft("fix the bug here", 7, "mention", "@a.ts")
  assert.equal(r.text, "fix the @a.ts bug here")
  assert.equal(applyDraft("fixthe", 3, "mention", "@a.ts").text, "fix @a.ts the")
  assert.equal(applyDraft("fixthe", 3, "mention", "@a.ts").caret, 10)
  assert.equal(applyDraft("look at", null, "mention", "@a.ts").text, "look at @a.ts ")
  assert.equal(applyDraft("look at ", null, "mention", "@a.ts").text, "look at @a.ts ")
  assert.equal(applyDraft("", null, "mention", "@a.ts").text, "@a.ts ")
  // Two mentions in a row keep what the first left.
  assert.equal(applyDraft(applyDraft("x", null, "mention", "@a").text, null, "mention", "@b").text, "x @a @b ")
})

test("an unsent message fills an empty box, else it is kept aside", () => {
  assert.deepEqual(applyDraft("  ", null, "restore", "hello"), { text: "hello", caret: 5 })
  const kept = applyDraft("typing", 6, "restore", "hello")
  assert.equal(kept.text, "typing")
  assert.equal(kept.unsent, "hello")
  // The same words again (the failed send and its event) offer nothing.
  assert.equal(applyDraft("hello", 5, "restore", "hello ").unsent, undefined)
})

test("a message taken back from the queue goes in front of what is typed", () => {
  assert.equal(applyDraft("", null, "edit", "queued").text, "queued")
  assert.equal(applyDraft("now", null, "edit", "queued").text, "queued\n\nnow")
})

test("paths with spaces are quoted and found again", () => {
  assert.equal(mentionOf("src/a.ts"), "@src/a.ts")
  assert.equal(mentionOf("my dir/a file.ts"), '@"my dir/a file.ts"')
  const text = 'see @"my dir/a fi'
  assert.deepEqual(mentionAt(text, text.length), { kind: "@", query: "my dir/a fi", start: 4 })
  assert.deepEqual(mentionAt("see @src/a", 10), { kind: "@", query: "src/a", start: 4 })
  assert.equal(mentionAt('see @"a b" and', 14), null)
  assert.deepEqual(mentionAt("/com", 4), { kind: "/", query: "com", start: 0 })
})

test("form values: numbers as numbers, empty as nothing", () => {
  assert.equal(formValue({ type: "number" }, "3.5"), 3.5)
  assert.equal(formValue({ type: "integer" }, "7.9"), 7)
  assert.equal(formValue({ type: "integer" }, ""), undefined)
  assert.equal(formValue({ type: "number" }, "abc"), undefined)
  assert.equal(formValue({ type: "boolean" }, undefined), false)
  assert.equal(formValue({ type: "string" }, ""), undefined)
  assert.equal(formValue({ type: "string" }, "x"), "x")
})

test("Restore on the unsent note puts the unsent message in front of what was typed since", () => {
  const r = applyDraft("typed since", 11, "edit", "unsent one")
  assert.equal(r.text, "unsent one\n\ntyped since")
  assert.equal(r.caret, "unsent one".length)
})

test("Redo takes back only the rewound text, where it still is as it was put", () => {
  assert.deepEqual(applyDraft("fix the bug", 3, "unrewind", "fix the bug"), { text: "", caret: 0 })
  assert.equal(applyDraft("fix the bug\n\ntyped", 3, "unrewind", "fix the bug").text, "typed")
  // The user changed it: it stays.
  assert.equal(applyDraft("fix the bug now", 3, "unrewind", "fix the bug").text, "fix the bug now")
  assert.equal(applyDraft("", null, "unrewind", "fix the bug").text, "")
})
