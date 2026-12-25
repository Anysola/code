/** Plan wording and saved resets as the window words them. Pure: no store, no DOM. */

import type { BankedReset } from "./bridge"

/** The `free` plan has no Code access: only Pro and Team run Anysola Code. */
export function isFree(plan: string | null | undefined): boolean {
  return plan?.trim().toLowerCase() === "free"
}

type Named = { plan: string | null; planLabel?: string | null }

/**
 * The plan as the window names it: the server's label ("Pro 5x") when it sends one, else "Pro",
 * "Team" from the plan id. `null`: no plan known.
 */
export function planName(account: Named): string | null {
  const label = typeof account.planLabel === "string" ? account.planLabel.trim() : ""
  if (label) return label
  const plan = account.plan?.trim()
  if (!plan) return null
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}

/** The sidebar's account line: "Pro plan", or the product's name when no plan is known. */
export function planLine(account: Named): string {
  const name = planName(account)
  return name ? `${name} plan` : "Anysola"
}

/**
 * What the app shows of an account's limits. A free account sees nothing of the windows, saved
 * resets or events (the server sends none that apply); every other plan sees all of it.
 * `needsPlan` is a free account: Code runs on a paid plan only.
 */
export function limitsView(account: { plan: string | null }): {
  windows: boolean
  resets: boolean
  event: boolean
  needsPlan: boolean
} {
  const free = isFree(account.plan)
  return { windows: !free, resets: !free, event: !free, needsPlan: free }
}

/**
 * Whether the account as last read keeps Code from working, so a plan bought in the browser would change it:
 * no plan, a plan without Code, or a turn the server refused for the account.
 */
export function waitsForPlan(account: { plan: string | null; included: boolean } | null, refused: boolean): boolean {
  return refused || (account !== null && (limitsView(account).needsPlan || !account.included))
}

export const NEEDS_PLAN = "Anysola Code runs on a Pro or Team plan."
export const PLANS_URL = "https://www.anysola.com/pricing"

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
