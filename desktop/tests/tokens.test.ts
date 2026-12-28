// Run: `npm test` (node's own runner, TypeScript stripped; no dependencies).
import assert from "node:assert/strict"
import { test } from "node:test"

import { NEEDS_PLAN, atLimit, creditsLine, isFree, limitsView, planLine, payingLine, planName, savedResets, waitsForPlan } from "../src/tokens.ts"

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

test("a full limit offers credits only when turning them on would let the next request go", () => {
  const credits = { on: false, balance: 2_385, needed: 1, paying: false, stoppedBy: "off" as const }
  assert.deepEqual(atLimit(credits, false), { detail: "Go on with your 2,385 credits at model price + 15%.", offer: "turnOn" })
  assert.equal(atLimit(credits, true).detail, "Use a saved reset, or go on with your 2,385 credits at model price + 15%.")
  const waits = { detail: "Sending waits until it resets.", offer: null }
  assert.deepEqual(atLimit({ ...credits, balance: 0 }, false), waits)
  assert.deepEqual(atLimit({ ...credits, balance: 12, needed: 39 }, false), waits)
  assert.deepEqual(atLimit(null, false), waits)
  assert.deepEqual(atLimit(undefined, true), { detail: "Sending waits until it resets, or until you use a saved reset.", offer: null })
})

test("credits that are on but can't pay say why, and where to change it", () => {
  const on = { on: true, balance: 0, needed: 1, paying: false, stoppedBy: "balance" as const }
  assert.deepEqual(atLimit(on, false), { detail: "You’re out of credits.", offer: "billing" })
  assert.equal(atLimit({ ...on, balance: 12, needed: 39 }, true).detail, "The next request needs 39 credits, you have 12.")
  assert.deepEqual(atLimit({ ...on, balance: 900, stoppedBy: "cap" }, false), { detail: "Your monthly credit cap is used up.", offer: "billing" })
  assert.equal(creditsLine(on), "0 credits left")
  assert.equal(creditsLine({ ...on, balance: 2_385, paying: true, stoppedBy: null }), "Paying now, 2,385 left")
  assert.equal(creditsLine({ ...on, balance: 12, needed: 39 }), "The next request needs 39, you have 12")
  assert.equal(creditsLine({ ...on, balance: 900, stoppedBy: "cap" }), "Your monthly cap is used up")
})

test("the line over the box says credits pay only while they do", () => {
  const credits = { on: true, balance: 2_385, needed: 1, paying: true, stoppedBy: null }
  assert.equal(payingLine(credits), "2,385 left")
  assert.equal(payingLine({ ...credits, paying: false }), null)
  assert.equal(payingLine(null), null)
})
