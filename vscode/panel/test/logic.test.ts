import assert from "node:assert/strict"
import { test } from "node:test"

import { applyDraft, base64Of, formValue, mentionAt, mentionOf, fileRefusal, Lru, ownCommand, ownWithImages, recallStep, untypedAfter, untypedSlash, uriList } from "../src/logic.ts"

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

test("ArrowUp recalls from an empty box, walks back, and Down walks forward to empty", () => {
  const h = ["third", "second", "first"]
  assert.equal(recallStep("up", "", 0, [], null), null)
  assert.deepEqual(recallStep("up", "", 0, h, null), { at: 0, text: "third" })
  assert.deepEqual(recallStep("up", "third", 0, h, 0), { at: 1, text: "second" })
  assert.deepEqual(recallStep("up", "first", 0, h, 2), { at: 2, text: "first" })
  assert.deepEqual(recallStep("down", "second", 6, h, 1), { at: 0, text: "third" })
  assert.deepEqual(recallStep("down", "third", 5, h, 0), { at: null, text: "" })
})

test("recall never replaces typed text", () => {
  const h = ["third", "second"]
  assert.equal(recallStep("up", "typed", 0, h, null), null)
  // Edited after being recalled: the walk is over.
  assert.equal(recallStep("up", "third!", 0, h, 0), null)
  assert.equal(recallStep("down", "third!", 6, h, 0), null)
  // Down with nothing recalled does nothing.
  assert.equal(recallStep("down", "", 0, h, null), null)
})

test("recall moves only from the first line up and the last line down", () => {
  const h = ["a\nb", "old"]
  assert.equal(recallStep("up", "a\nb", 3, h, 0), null)
  assert.deepEqual(recallStep("up", "a\nb", 1, h, 0), { at: 1, text: "old" })
  assert.equal(recallStep("down", "a\nb", 1, h, 0), null)
  assert.deepEqual(recallStep("down", "a\nb", 3, h, 0), { at: null, text: "" })
})

test("a recalled message goes through the draft path as the whole text", () => {
  assert.deepEqual(applyDraft("", null, "recall", "older"), { text: "older", caret: 5 })
})

test("the panel's own commands are found, with and without text", () => {
  assert.deepEqual(ownCommand("/undo"), { name: "undo", arg: "" })
  assert.deepEqual(ownCommand("  /new  "), { name: "new", arg: "" })
  assert.equal(ownCommand("/undo it"), null)
  assert.equal(ownCommand("/review"), null)
  assert.deepEqual(ownCommand("/btw why is it slow?"), { name: "btw", arg: "why is it slow?" })
  assert.deepEqual(ownCommand("/btw"), { name: "btw", arg: "" })
  assert.deepEqual(ownCommand("/memory use tabs"), { name: "memory", arg: "use tabs" })
  assert.equal(ownCommand("explain /undo"), null)
})

test("dropped data: base64 payload and uri-list lines", () => {
  assert.equal(base64Of("data:image/png;base64,QUJD"), "QUJD")
  assert.deepEqual(uriList("# c\r\nfile:///a/b.ts\r\n\nfile:///c\n"), ["file:///a/b.ts", "file:///c"])
})

test("a mention with its own trailing space gets one space after it", () => {
  assert.equal(applyDraft("", null, "mention", "@notes.txt ").text, "@notes.txt ")
})

test("only typing clears the origin; a mention leaves it", () => {
  assert.equal(untypedAfter(false, "recall", true), true)
  assert.equal(untypedAfter(false, "edit", true), true)
  assert.equal(untypedAfter(true, "mention", true), true)
  assert.equal(untypedAfter(false, "mention", true), false)
  assert.equal(untypedAfter(true, "typed", true), false)
  assert.equal(untypedAfter(false, "restore", false), false)
})

test("an untyped slash line does not run", () => {
  assert.equal(untypedSlash(true, "  /undo"), true)
  assert.equal(untypedSlash(true, "hello"), false)
  assert.equal(untypedSlash(false, "/undo"), false)
})

test("an own command with images stays in the box, with the reason", () => {
  assert.equal(ownWithImages("/btw why?"), "A side question can't take images.")
  assert.equal(ownWithImages("/memory note"), "A memory note can't take images.")
  assert.equal(ownWithImages("/undo"), "Remove the images to run /undo.")
  assert.equal(ownWithImages("/retry"), "Remove the images to run /retry.")
  assert.equal(ownWithImages("look at this"), null)
  assert.equal(ownWithImages("/btwx"), null)
})

test("a file is refused by type and size before any read", () => {
  const types = new Set(["image/png"])
  assert.equal(fileRefusal({ type: "image/png", size: 10, name: "a.png" }, types, 100), null)
  assert.match(fileRefusal({ type: "video/mp4", size: 10, name: "a.mp4" }, types, 100)!, /isn't a PNG/)
  assert.equal(fileRefusal({ type: "image/png", size: 5 * 1024 * 1024 + 1, name: "big.png" }, types, 5 * 1024 * 1024), "big.png is over 5 MB.")
})

test("Lru keeps the most recently used", () => {
  const c = new Lru<number>(2)
  c.set("a", 1)
  c.set("b", 2)
  c.get("a")
  c.set("c", 3)
  assert.equal(c.get("b"), undefined)
  assert.equal(c.get("a"), 1)
  assert.equal(c.size, 2)
})

test("a message that came back after a failed send is still the user's typing", () => {
  assert.equal(untypedAfter(false, "restore", true), false)
  assert.equal(untypedAfter(true, "restore", true), true)
  assert.equal(untypedAfter(false, "recall", true), true)
})
