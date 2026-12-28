import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { PAGE_INVOKES, refusal } from "../src/allow.ts"

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(name) ? [p] : []
  })
}

const panel = join(import.meta.dirname, "../../panel/src")

test("every invoke(\"...\") the panel makes is allowed, and every allowed name is called", () => {
  const used = new Set<string>()
  for (const file of sources(panel)) {
    if (file.endsWith("/host.ts")) continue
    for (const m of readFileSync(file, "utf8").matchAll(/\binvoke(?:<[^(]*>)?\(\s*["'`]([a-z_]+)["'`]/g)) used.add(m[1]!)
  }
  assert.ok(used.size > 10, "found the panel's invoke calls")
  assert.deepEqual([...used].filter((n) => !PAGE_INVOKES.has(n)).sort(), [], "called by the panel, not allowed (add to src/allow.ts)")
  assert.deepEqual([...PAGE_INVOKES].filter((n) => !used.has(n)).sort(), [], "allowed, never called by the panel (remove from src/allow.ts)")
})

test("refusals", () => {
  assert.equal(refusal("sessions", {}), null)
  assert.equal(refusal("worktree_apply", {}), "Not available here.")
  assert.equal(refusal("data_clear", {}), "Not available here.")
  assert.equal(refusal("prompt", { directory: "/w", request: { text: "x" } }), "Not available here.")
  assert.equal(refusal("prompt", { directory: "/w", request: { place: "folder", mode: "edits" } }), null)
  // A turn runs under one of the picker's modes only.
  assert.equal(refusal("prompt", { directory: "/w", request: { place: "folder" } }), "Bad arguments.")
  assert.equal(refusal("prompt", { directory: "/w", request: { place: "folder", mode: "bypass" } }), "Bad arguments.")
  assert.equal(refusal("queue_send", { directory: "/w", sessionId: "s", mode: "auto" }), null)
  assert.equal(refusal("queue_send", { directory: "/w", sessionId: "s" }), "Bad arguments.")
  assert.equal(refusal("resend", { directory: "/w", sessionId: "s", messageId: "m", text: null, mode: "x" }), "Bad arguments.")
  assert.equal(refusal("add_memory", { directory: "/w", scope: "project", text: "x" }), null)
  assert.equal(refusal("add_memory", { directory: "/w", scope: "/etc/passwd", text: "x" }), "Bad arguments.")
  assert.equal(refusal("prompt", { directory: "/w", request: { place: "worktree" } }), "Not available here.")
  assert.equal(refusal("run_command", { request: { place: "worktree" } }), "Not available here.")
  assert.equal(refusal("prompt", { directory: "/w", request: {} }), "Not available here.")
  assert.equal(refusal("prompt", { directory: "/w", request: { place: null } }), "Not available here.")
  assert.equal(refusal("run_command", { request: {} }), "Not available here.")
  assert.equal(refusal("run_command", { request: { place: "folder", mode: "ask" } }), null)
  assert.equal(refusal("prompt", {}), "Bad arguments.")
  assert.equal(refusal("limits_credits", { on: true }), null)
  assert.equal(refusal("limits_credits", {}), "Bad arguments.")
})
