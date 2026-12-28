/** Plan wording and saved resets as the window words them. Pure: no store, no DOM. */

import type { Account, BankedReset, Credits, Window } from "./bridge"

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

export const BILLING_URL = "https://account.anysola.com/billing"
/** What credits cost past a limit, as every place that turns them on says it. */
export const CREDITS_PRICE = "model price + 15%"

const count = (n: number) => n.toLocaleString("en-US")

type Limited = { fiveHour: Window | null; weekly: Window | null; blockedBy: "five_hour" | "weekly" | null; credits?: Credits | null; event: { mode: string } | null }

/** The account's credits where they matter: not while an unlimited promotion makes every request free. */
export function creditsOf(account: Limited | null): Credits | null {
  return account && account.event?.mode !== "unlimited" ? (account.credits ?? null) : null
}

/** A limit stands between the person and the plan: something bought, changed or reset elsewhere changes it. */
export function atFullLimit(account: Limited | null): boolean {
  return account !== null && (account.blockedBy !== null || !!account.credits?.paying)
}

/** When the full windows end and the account is worth reading again; `null` when none is full. */
export function fullUntil(account: Limited | null): number | null {
  if (!account || !atFullLimit(account)) return null
  const ends = [account.fiveHour, account.weekly].flatMap((w) => (w && w.percent >= 100 && w.resetsAt ? [Date.parse(w.resetsAt)] : []))
  return ends.length > 0 ? Math.min(...ends) : null
}

/** The account with what a change to its limits answered. */
export function withLimits(account: Account | null, limits: Partial<Account>): Account | null {
  return account && !account.expired ? ({ ...account, ...limits } as Account) : account
}

/**
 * What a full limit's strip says and offers besides a saved reset (`saved`): turning credits on, or
 * where to add some or change the cap when they are on but can't pay.
 */
export function atLimit(credits: Credits | null | undefined, saved: boolean): { detail: string; offer: "turnOn" | "billing" | null } {
  const waits = saved ? "Sending waits until it resets, or until you use a saved reset." : "Sending waits until it resets."
  if (!credits) return { detail: waits, offer: null }
  if (credits.stoppedBy === "off" && !credits.capped && credits.balance >= credits.needed)
    return { detail: `${saved ? "Use a saved reset, or go on" : "Go on"} with your ${count(credits.balance)} credits at ${CREDITS_PRICE}.`, offer: "turnOn" }
  if (credits.stoppedBy === "balance")
    return {
      detail: credits.balance === 0 ? "You’re out of credits." : `The next request needs ${count(credits.needed)} credits, you have ${count(credits.balance)}.`,
      offer: "billing",
    }
  if (credits.stoppedBy === "cap") return { detail: "Your monthly credit cap is used up.", offer: "billing" }
  return { detail: waits, offer: null }
}

/** Said over the box while each request is paid with credits; `null` while none is. */
export function payingLine(credits: Credits | null | undefined): string | null {
  return credits?.paying ? `${count(credits.balance)} left` : null
}

/** The credits row in Settings: what is left, and whether they pay now. */
export function creditsLine(credits: Credits): string {
  if (credits.paying) return `Paying now, ${count(credits.balance)} left`
  if (credits.capped) return "Your monthly cap is used up"
  if (credits.stoppedBy === "balance" && credits.balance > 0) return `The next request needs ${count(credits.needed)}, you have ${count(credits.balance)}`
  return `${count(credits.balance)} credits left`
}
