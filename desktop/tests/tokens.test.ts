// Run: `npm test` (node's own runner, TypeScript stripped; no dependencies).
import assert from "node:assert/strict"
import { test } from "node:test"

import { formatTokens, leftLine, isPackOnly, limitsView, normalizeCode, modelNames, packLow, packPercent, packsNoun, planLine, packsHint, planName, showsBilling, showsIncluded, tokensLeft, withPackUse } from "../src/tokens.ts"

test("formatTokens follows the account's K/M/B rule", () => {
  assert.equal(formatTokens(500_000_000), "500M")
  assert.equal(formatTokens(412_000_000), "412M")
  assert.equal(formatTokens(1_500_000_000), "1.5B")
  assert.equal(formatTokens(1_000_000_000), "1B")
  assert.equal(formatTokens(750_000), "750K")
  assert.equal(formatTokens(12_345_678), "12.3M")
  assert.equal(formatTokens(123_456_789), "123M")
  assert.equal(formatTokens(999), "999")
  assert.equal(formatTokens(0), "0")
  assert.equal(formatTokens(-5), "0")
})

test("a pack reads as what is left", () => {
  const pack = { tokens: 500_000_000, usedTokens: 88_000_000 }
  assert.equal(leftLine(pack), "412M of 500M tokens left")
  assert.equal(tokensLeft({ tokens: 100, usedTokens: 130 }), 0, "an overshoot is none left")
  assert.equal(leftLine({ tokens: 100_000_000, usedTokens: 130_000_000 }), "0 of 100M tokens left")
  assert.ok(Math.abs(packPercent(pack) - 17.6) < 1e-9)
  assert.equal(packPercent({ tokens: 0, usedTokens: 0 }), 100)
  assert.equal(packLow({ tokens: 100, usedTokens: 90 }), true)
  assert.equal(packLow({ tokens: 100, usedTokens: 89 }), false)
})

test("a credit pack reads as credits, any other as tokens", () => {
  assert.equal(leftLine({ tokens: 500_000_000, usedTokens: 88_000_000, unit: "credits" }), "412M of 500M credits left")
  assert.equal(leftLine({ tokens: 500_000_000, usedTokens: 88_000_000, unit: "tokens" }), "412M of 500M tokens left")
  assert.equal(leftLine({ tokens: 500_000_000, usedTokens: 88_000_000 }), "412M of 500M tokens left")
  assert.equal(leftLine({ tokens: 100, usedTokens: 130, unit: "credits" }), "0 of 100 credits left")
  // The share and the low warning do not depend on the unit.
  assert.equal(packPercent({ tokens: 100, usedTokens: 25, unit: "credits" }), 25)
  assert.equal(packLow({ tokens: 100, usedTokens: 90, unit: "credits" }), true)
  assert.equal(packLow({ tokens: 100, usedTokens: 89, unit: "credits" }), false)
  assert.equal(packsNoun([{}, {}]), "Tokens")
  assert.equal(packsNoun([{ unit: "credits" }]), "Credits")
  assert.equal(packsNoun([{}, { unit: "credits" }]), "Tokens and credits")
})

test("model ids become the names the app knows, else stay", () => {
  const known = [{ id: "claude-sonnet-5-5", name: "Sonnet 5.5" }]
  assert.deepEqual(modelNames(["claude-sonnet-5-5", "claude-x"], known), ["Sonnet 5.5", "claude-x"])
  assert.deepEqual(modelNames(["a"], undefined), ["a"])
})

test("a usage event moves its pack forward only", () => {
  const packs = [
    { id: "a", models: [], tokens: 100, usedTokens: 10, expiresAt: "2099-01-01T00:00:00.000Z" },
    { id: "b", models: [], tokens: 100, usedTokens: 50, expiresAt: "2099-01-02T00:00:00.000Z" },
  ]
  const next = withPackUse(packs, { id: "a", tokens: 100, usedTokens: 25 })
  assert.equal(next[0].usedTokens, 25)
  assert.equal(next[1], packs[1])
  assert.equal(withPackUse(next, { id: "a", tokens: 100, usedTokens: 20 }), next, "older totals are ignored")
  assert.equal(withPackUse(packs, { id: "zzz", tokens: 1, usedTokens: 1 }), packs, "unknown pack")
  assert.equal(withPackUse(packs, null), packs)
})

test("a usage event never turns a credit pack back into tokens", () => {
  const packs = [
    { id: "c", models: [], tokens: 100, usedTokens: 10, unit: "credits" as const, expiresAt: null },
    { id: "t", models: [], tokens: 100, usedTokens: 10, expiresAt: null },
  ]
  const bare = withPackUse(packs, { id: "c", tokens: 100, usedTokens: 20 })
  assert.equal(bare[0].unit, "credits")
  assert.equal(bare[0].usedTokens, 20)
  assert.equal(withPackUse(packs, { id: "c", tokens: 100, usedTokens: 20, unit: "tokens" })[0].unit, "credits")
  const named = withPackUse(packs, { id: "t", tokens: 100, usedTokens: 10, unit: "credits" })
  assert.equal(named[1].unit, "credits", "an event naming credits is taken even with the same total")
  assert.equal(withPackUse(packs, { id: "c", tokens: 100, usedTokens: 5, unit: "credits" }), packs, "older totals are ignored")
})

test("a free account sees packs only; other plans see everything", async () => {
  const { isFree, limitsView } = await import("../src/tokens.ts")
  const pack = { id: "p", models: [], tokens: 100, usedTokens: 10, expiresAt: null }
  const spent = { ...pack, usedTokens: 100 }
  assert.equal(isFree("free"), true)
  assert.equal(isFree("Free "), true)
  assert.equal(isFree("pro"), false)
  assert.equal(isFree(null), false)
  assert.deepEqual(limitsView({ plan: "free", packs: [pack] }), { windows: false, resets: false, event: false, needsPack: false })
  assert.deepEqual(limitsView({ plan: "free", packs: [] }), { windows: false, resets: false, event: false, needsPack: true })
  assert.equal(limitsView({ plan: "free", packs: [spent] }).needsPack, true)
  assert.deepEqual(limitsView({ plan: "pro", packs: [pack] }), { windows: true, resets: true, event: true, needsPack: false })
  assert.equal(limitsView({ plan: "team", packs: [] }).needsPack, false)
  assert.equal(limitsView({ plan: null, packs: [] }).windows, true)
})

test("a free account on a Code pack is named for the pack, not Free", () => {
  const pack = { id: "p", models: [], tokens: 10, usedTokens: 1, expiresAt: null }
  assert.equal(planName({ plan: "free", packs: [pack] }), "Code pack")
  assert.equal(planLine({ plan: "free", packs: [pack] }), "Code pack")
  // The pack is used up: Free again.
  assert.equal(planName({ plan: "free", packs: [{ ...pack, usedTokens: 10 }] }), "Free")
  assert.equal(planLine({ plan: "free", packs: [] }), "Free plan")
  // A paid plan keeps its name with or without a pack.
  assert.equal(planLine({ plan: "pro", packs: [pack] }), "Pro plan")
  assert.equal(planName({ plan: null, packs: [pack] }), null)
  assert.equal(planLine({ plan: null, packs: [] }), "Anysola")
})

test("a pack-only account is a free plan with at least one pack, used up or not", async () => {
  const { GIFT_URL, limitsView } = await import("../src/tokens.ts")
  const left = { id: "p", models: [], tokens: 100, usedTokens: 10, expiresAt: null }
  const spent = { ...left, usedTokens: 100 }
  assert.equal(isPackOnly({ plan: "free", packs: [left] }), true)
  assert.equal(isPackOnly({ plan: "Free ", packs: [spent] }), true, "used up still counts")
  assert.equal(isPackOnly({ plan: "free", packs: [] }), false)
  assert.equal(isPackOnly({ plan: "pro", packs: [left] }), false)
  assert.equal(isPackOnly({ plan: "team", packs: [] }), false)
  assert.equal(isPackOnly({ plan: null, packs: [left] }), false)
  // The sidebar's "needs a pack" state: a used-up pack-only account vs a free account with none.
  assert.equal(limitsView({ plan: "free", packs: [spent] }).needsPack, true)
  assert.equal(isPackOnly({ plan: "free", packs: [spent] }) && limitsView({ plan: "free", packs: [spent] }).needsPack, true)
  assert.equal(isPackOnly({ plan: "free", packs: [] }), false)
  assert.equal(GIFT_URL, "https://code.anysola.com/")
})

test("a code holder is pack-only with a pack or without, and reads as a Code pack", () => {
  const spent = [{ id: "p", models: [], tokens: 100, usedTokens: 100, expiresAt: null }]
  const holder = { plan: "free", packs: spent, holder: true }
  assert.equal(isPackOnly(holder), true)
  assert.equal(isPackOnly({ plan: "free", packs: [], holder: true }), true, "a holder whose packs ended is still a holder")
  assert.equal(planName(holder), "Code pack", "also when the pack is used up")
  assert.equal(planLine({ plan: "free", packs: [], holder: true }), "Code pack")
  assert.equal(limitsView(holder).windows, false)
  assert.equal(limitsView(holder).needsPack, true)
  // An account without the flag (an older gateway) reads as it always did.
  assert.equal(isPackOnly({ plan: "pro", packs: spent }), false)
  assert.equal(planName({ plan: "free", packs: spent }), "Free")
})

test("a typed code is trimmed and lower case", () => {
  assert.equal(normalizeCode("  ABC-12345678\n"), "abc-12345678")
})

test("a code holder gets no Billing page, no Included row, and its own packs hint", () => {
  assert.equal(showsBilling({ holder: true }), false)
  assert.equal(showsBilling({ holder: false }), true)
  assert.equal(showsBilling({}), true, "an account with a pack keeps Billing")
  assert.equal(showsBilling(null), true, "before the account loads nothing is hidden")
  assert.equal(showsIncluded({ holder: true }), false)
  assert.equal(showsIncluded({}), true)
  assert.equal(packsHint({ holder: true }), "Credits left per pack")
  assert.equal(packsHint({}), "Credits left, spend per model and new codes")
})
