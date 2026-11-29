// Run: `npm test` (node's own runner, TypeScript stripped; no dependencies).
import assert from "node:assert/strict"
import { test } from "node:test"

import { formatTokens, leftLine, modelNames, packLow, packPercent, tokensLeft, withPackUse } from "../src/tokens.ts"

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
