// Run: `npm test` (node's own runner, TypeScript stripped; no dependencies).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isFree, limitsView, NEEDS_PLAN, planLine, planName, savedResets, waitsForPlan } from "../src/tokens.ts"

test("only the free plan is free", () => {
  assert.equal(isFree("free"), true)
  assert.equal(isFree("Free "), true)
  assert.equal(isFree("pro"), false)
  assert.equal(isFree(null), false)
})

test("a free account sees no limits and is told to get a plan; other plans see everything", () => {
  assert.deepEqual(limitsView({ plan: "free" }), { windows: false, resets: false, event: false, needsPlan: true })
  assert.deepEqual(limitsView({ plan: "pro" }), { windows: true, resets: true, event: true, needsPlan: false })
  assert.equal(limitsView({ plan: "team" }).needsPlan, false)
  assert.equal(limitsView({ plan: null }).windows, true)
  assert.equal(NEEDS_PLAN, "Anysola Code runs on a Pro or Team plan.")
})

test("the account is read again on return only while it is what stops Code", () => {
  assert.equal(waitsForPlan({ plan: "free", included: false }, false), true)
  assert.equal(waitsForPlan({ plan: "team", included: false }, false), true)
  assert.equal(waitsForPlan({ plan: "pro", included: true }, false), false)
  // Refused before the account was read, or by an account read before the plan ended.
  assert.equal(waitsForPlan(null, true), true)
  assert.equal(waitsForPlan({ plan: "pro", included: true }, true), true)
  assert.equal(waitsForPlan(null, false), false)
})

test("the plan is named as the server sends it", () => {
  assert.equal(planName({ plan: "pro" }), "Pro")
  assert.equal(planName({ plan: "free" }), "Free")
  assert.equal(planName({ plan: null }), null)
  assert.equal(planLine({ plan: "team" }), "Team plan")
  assert.equal(planLine({ plan: null }), "Anysola")
})

test("the server's plan label wins; without one the plan id names it", () => {
  assert.equal(planName({ plan: "pro", planLabel: "Pro 5x" }), "Pro 5x")
  assert.equal(planName({ plan: "pro", planLabel: " Pro 10x " }), "Pro 10x")
  assert.equal(planLine({ plan: "pro", planLabel: "Pro 10x" }), "Pro 10x plan")
  assert.equal(planName({ plan: "pro", planLabel: null }), "Pro")
  assert.equal(planName({ plan: "pro", planLabel: "  " }), "Pro")
  assert.equal(planName({ plan: "team" }), "Team")
})

test("saved resets list every one held and offer the first unless it waits", () => {
  const a = { id: "a", expiresAt: "2099-01-02T00:00:00Z", scope: "both" as const }
  const b = { id: "b", expiresAt: "2099-01-01T00:00:00Z", scope: "five_hour" as const }
  const ready = savedResets({ bank: [b, a], held: [a, b] })
  assert.deepEqual(ready.held.map((r) => r.id), ["b", "a"])
  assert.equal(ready.next?.id, "b")
  assert.equal(ready.waiting, undefined)
  const waits = savedResets({ bank: [], held: [{ ...b, keptBecause: "Your weekly limit is full." }] })
  assert.equal(waits.next, undefined)
  assert.equal(waits.waiting, "Your weekly limit is full.")
})
