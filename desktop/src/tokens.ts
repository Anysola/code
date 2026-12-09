/** Token and credit counts and Code packs as the window words them. Pure: no store, no DOM. */

import type { BankedReset, CodePack, ModelOption, PackUnit } from "./bridge"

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

/** What a pack's numbers are called: "credits" for a credit pack, "tokens" for any other. */
export function packUnit(pack: Pick<CodePack, "unit">): "credits" | "tokens" {
  return pack.unit === "credits" ? "credits" : "tokens"
}

/** "Tokens", "Credits" or "Tokens and credits": what a list of packs holds, for a heading note. */
export function packsNoun(packs: Pick<CodePack, "unit">[]): string {
  const credits = packs.filter((p) => p.unit === "credits").length
  if (credits === 0) return "Tokens"
  return credits === packs.length ? "Credits" : "Tokens and credits"
}

/** The allowance not used yet (tokens or credits); a request may overshoot the last ones, which reads as none. */
export function tokensLeft(pack: Pick<CodePack, "tokens" | "usedTokens">): number {
  return Math.max(0, pack.tokens - pack.usedTokens)
}

/** "412M of 500M tokens left", or "... credits left" for a credit pack. */
export function leftLine(pack: Pick<CodePack, "tokens" | "usedTokens" | "unit">): string {
  return `${formatTokens(tokensLeft(pack))} of ${formatTokens(pack.tokens)} ${packUnit(pack)} left`
}

/** Share used, 0 to 100 (a pack with no tokens counts as used up). */
export function packPercent(pack: Pick<CodePack, "tokens" | "usedTokens">): number {
  if (pack.tokens <= 0) return 100
  return Math.min(100, Math.max(0, (pack.usedTokens / pack.tokens) * 100))
}

/** A pack with a tenth or less of its allowance left, or none. */
export function packLow(pack: Pick<CodePack, "tokens" | "usedTokens">): boolean {
  return packPercent(pack) >= 90
}

/** An active pack with allowance left: the server lets requests through on it, whatever the windows say. */
export function hasPackLeft(packs: CodePack[] | undefined): boolean {
  return !!packs?.some((p) => tokensLeft(p) > 0)
}

/** The names the app knows from its config; an id it doesn't know stays as it is. */
export function modelNames(ids: string[], known: Pick<ModelOption, "id" | "name">[] | undefined): string[] {
  return ids.map((id) => known?.find((m) => m.id === id)?.name ?? id)
}

/** A usage event's pack, taken into the account's packs: totals only go forward, and a unit the event leaves out never downgrades a credit pack. */
export function withPackUse(
  packs: CodePack[],
  used: { id: string; tokens: number; usedTokens: number; unit?: PackUnit } | null | undefined,
): CodePack[] {
  if (!used) return packs
  const at = packs.findIndex((p) => p.id === used.id)
  if (at < 0) return packs
  const unit = used.unit === "credits" && packs[at].unit !== "credits" ? "credits" : null
  if (packs[at].usedTokens >= used.usedTokens && !unit) return packs
  return packs.map((p, i) =>
    i === at ? { ...p, usedTokens: Math.max(p.usedTokens, used.usedTokens), ...(unit ? { unit } : {}) } : p,
  )
}

/** The `free` plan has no Code limits of its own: only a pack (from a gift) lets it in. */
export function isFree(plan: string | null | undefined): boolean {
  return plan?.trim().toLowerCase() === "free"
}

/**
 * The plan as the window names it: "Pro", "Team". A free account that runs on a Code pack is
 * named for the pack ("Code pack"), since "Free" beside a paid pack reads as a mistake; with no
 * pack left it is "Free" again. `null`: no plan known.
 */
export function planName(account: { plan: string | null; packs: CodePack[]; holder?: boolean }): string | null {
  // A holder has no plan to name: what runs Code for it is the pack, used up or not.
  if (account.holder) return "Code pack"
  const plan = account.plan?.trim()
  if (!plan) return null
  if (isFree(plan) && hasPackLeft(account.packs)) return "Code pack"
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}

/**
 * A pack-only account: a free plan holding at least one pack, used up or not. Its holder came for
 * the packs alone, so the app sends them to the code page, not the rest of Anysola. A holder (signed
 * in with a code, no account) is always one, with a pack or not.
 */
export function isPackOnly(account: { plan: string | null; packs: CodePack[]; holder?: boolean }): boolean {
  return !!account.holder || (isFree(account.plan) && account.packs.length > 0)
}

/** The sidebar's account line: "Pro plan", "Code pack", or the product's name when no plan is known. */
export function planLine(account: { plan: string | null; packs: CodePack[]; holder?: boolean }): string {
  const name = planName(account)
  if (!name) return "Anysola"
  return name === "Code pack" ? name : `${name} plan`
}

/**
 * What the app shows of an account's limits. A free account sees its Code packs and nothing of
 * the windows, saved resets or events (the server sends none that apply); every other plan
 * sees all of it. `needsPack` is a free account with no pack that has tokens left.
 */
export function limitsView(account: { plan: string | null; packs: CodePack[]; holder?: boolean }): {
  windows: boolean
  resets: boolean
  event: boolean
  needsPack: boolean
} {
  const free = isFree(account.plan) || !!account.holder
  return { windows: !free, resets: !free, event: !free, needsPack: free && !hasPackLeft(account.packs) }
}

export const NEEDS_PACK = "Anysola Code runs on a Pro plan or a Code pack."
export const PLANS_URL = "https://www.anysola.com/pricing"
/** Where a pack code is redeemed and packs are managed (the one page a pack holder needs). */
export const GIFT_URL = "https://code.anysola.com/"
/** What a pack-only account sees where others get {@link NEEDS_PACK}. */
export const PACK_USED_UP = "Your Code pack is used up."
/** The "Your packs" row's sub-label: a holder checks a code's credits there, an account also spends per model. */
export function packsHint(account: { holder?: boolean }): string {
  return account.holder ? "Credits left per pack" : "Credits left, spend per model and new codes"
}
/** Settings > Billing exists for everyone but a holder: its page would only repeat the plan and the packs link. */
export function showsBilling(account: { holder?: boolean } | null | undefined): boolean {
  return !account?.holder
}
/** The "Anysola Code: Included" row says nothing to a holder, whose only way in is the pack. */
export function showsIncluded(account: { holder?: boolean }): boolean {
  return !account.holder
}
/** The Terms and Privacy Policy a code holder agrees to when signing in. */
export const TERMS_URL = "https://www.anysola.com/terms"
export const PRIVACY_URL = "https://www.anysola.com/privacy"
/** A holder's pack code as typed: trimmed and lower case, as the shell sends it. */
export const normalizeCode = (code: string) => code.trim().toLowerCase()
/** Shown in the code box. */
export const CODE_PLACEHOLDER = "abc-12345678"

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
