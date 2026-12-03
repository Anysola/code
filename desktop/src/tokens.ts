/** Token counts and Code packs as the window words them. Pure: no store, no DOM. */

import type { BankedReset, CodePack, ModelOption } from "./bridge"

/**
 * "500M", "1.5B", "750K": a token count in a few characters. The same rule as the Account web
 * app's `formatTokens` (`code-pack-core.ts`), kept here on its own: whole numbers have no
 * decimals, a hundred or more of a unit is rounded whole, below that one decimal.
 */
export function formatTokens(n: number): string {
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ]
  for (const [size, unit] of units) {
    if (n >= size) {
      const v = n / size
      const text = Number.isInteger(v) ? String(v) : v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
      return `${text}${unit}`
    }
  }
  return String(Math.max(0, Math.round(n)))
}

/** Tokens not used yet; a request may overshoot the last ones, which reads as none. */
export function tokensLeft(pack: Pick<CodePack, "tokens" | "usedTokens">): number {
  return Math.max(0, pack.tokens - pack.usedTokens)
}

/** "412M of 500M tokens left". */
export function leftLine(pack: Pick<CodePack, "tokens" | "usedTokens">): string {
  return `${formatTokens(tokensLeft(pack))} of ${formatTokens(pack.tokens)} tokens left`
}

/** Share used, 0 to 100 (a pack with no tokens counts as used up). */
export function packPercent(pack: Pick<CodePack, "tokens" | "usedTokens">): number {
  if (pack.tokens <= 0) return 100
  return Math.min(100, Math.max(0, (pack.usedTokens / pack.tokens) * 100))
}

/** A pack with a tenth or less of its tokens left, or none. */
export function packLow(pack: Pick<CodePack, "tokens" | "usedTokens">): boolean {
  return packPercent(pack) >= 90
}

/** An active pack with tokens left: the server lets requests through on it, whatever the windows say. */
export function hasPackLeft(packs: CodePack[] | undefined): boolean {
  return !!packs?.some((p) => tokensLeft(p) > 0)
}

/** The names the app knows from its config; an id it doesn't know stays as it is. */
export function modelNames(ids: string[], known: Pick<ModelOption, "id" | "name">[] | undefined): string[] {
  return ids.map((id) => known?.find((m) => m.id === id)?.name ?? id)
}

/** A usage event's pack, taken into the account's packs: totals only go forward. */
export function withPackUse(
  packs: CodePack[],
  used: { id: string; tokens: number; usedTokens: number } | null | undefined,
): CodePack[] {
  if (!used) return packs
  const at = packs.findIndex((p) => p.id === used.id)
  if (at < 0 || packs[at].usedTokens >= used.usedTokens) return packs
  return packs.map((p, i) => (i === at ? { ...p, usedTokens: used.usedTokens } : p))
}

/** The `free` plan has no Code limits of its own: only a pack (from a gift) lets it in. */
export function isFree(plan: string | null | undefined): boolean {
  return plan?.trim().toLowerCase() === "free"
}

/**
 * What the app shows of an account's limits. A free account sees its Code packs and nothing of
 * the windows, saved resets or events (the server sends none that apply); every other plan
 * sees all of it. `needsPack` is a free account with no pack that has tokens left.
 */
export function limitsView(account: { plan: string | null; packs: CodePack[] }): {
  windows: boolean
  resets: boolean
  event: boolean
  needsPack: boolean
} {
  const free = isFree(account.plan)
  return { windows: !free, resets: !free, event: !free, needsPack: free && !hasPackLeft(account.packs) }
}

export const NEEDS_PACK = "Anysola Code runs on a Pro plan or a Code pack."
export const PLANS_URL = "https://www.anysola.com/pricing"
export const GIFT_URL = "https://www.anysola.com/gift"

/**
 * What the saved-resets row shows: every reset held, and either the one "Use" spends (the server's
 * first offered) or why it waits. `held` is `bank` from a server older than it.
 */
export function savedResets(account: { bank: BankedReset[]; held: BankedReset[] }) {
  const at = (r: BankedReset) => (r.expiresAt ? Date.parse(r.expiresAt) : Infinity)
  const held = [...account.held].sort((a, b) => at(a) - at(b))
  const next = account.bank[0]
  const waiting = next ? held.find((r) => r.id === next.id)?.keptBecause : held[0]?.keptBecause
  return { held, next: next && !waiting ? next : undefined, waiting }
}
