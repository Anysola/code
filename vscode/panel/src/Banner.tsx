// Why the chat can't send now, and the way forward: the desktop's `Banner` / `useBlocked`
// (desktop/src/conversation.tsx) on VS Code's theme. One strip at a time, the one that explains the most pressing thing first.
import { useEffect, useState } from "react"

import type { Account } from "../../../desktop/src/bridge"
import { atLimit, BILLING_URL, creditsOf, fullUntil, limitsView, NEEDS_PLAN, payingLine, PLANS_URL } from "../../../desktop/src/tokens"
import { invoke, openUrl } from "./host"
import { Icon } from "./Icon"
import { chooseCredits, chooseModel, dismissNotice, loadAccount, retryConnection, setAccount, showAccount, signOut, useStore } from "./store"
import { until } from "./util"

type Signed = Extract<Account, { expired: false }>

/** The window that refuses requests now: from the account, or from the turn that just hit it. */
export function useBlocked(): { scope: "five_hour" | "weekly"; resets: string | null } | null {
  const account = useStore((s) => (s.account && !s.account.expired ? (s.account as Signed) : null))
  const status = useStore((s) => s.chat?.status)
  // A free account has no windows: nothing here is a window's doing, whatever a turn's error says.
  if (account && !limitsView(account).windows) return null
  const hit = status?.kind === "failed" && status.errorKind === "limit"
  // Once the account is known it decides (it is read again after a failure and after a reset is used); the failed
  // turn only stands in while it isn't.
  const scope = account ? account.blockedBy : hit ? "five_hour" : null
  if (!scope) return null
  const window = scope === "weekly" ? account?.weekly : account?.fiveHour
  return { scope, resets: until(window?.resetsAt ?? null) }
}

function Strip({ icon, title, detail, children }: { icon: string; title: React.ReactNode; detail?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="line banner strip" role="status">
      <Icon name={icon} />
      <div className="strip-text">
        <div className="selectable">{title}</div>
        {detail && <div className="muted small selectable">{detail}</div>}
      </div>
      {children && <div className="strip-actions">{children}</div>}
    </div>
  )
}

function Blocked({ blocked }: { blocked: NonNullable<ReturnType<typeof useBlocked>> }) {
  const account = useStore((s) => s.account)
  const live = account && !account.expired ? account : null
  const [working, setWorking] = useState(false)
  // Kept with what the strip said then: a newer reason takes its place.
  const [problem, setProblem] = useState<{ text: string; under: string } | null>(null)
  const saved = live?.bank.find((r) => r.scope === "both" || (r.scope === "five_hour" && blocked.scope === "five_hour"))
  const { detail, offer } = atLimit(creditsOf(live), !!saved)
  const goOn = async (how: "reset" | "credits") => {
    setWorking(true)
    setProblem(null)
    try {
      if (how === "reset") setAccount(await invoke<Account>("limits_redeem"))
      else await chooseCredits(true)
    } catch (e) {
      setProblem({ text: typeof e === "string" ? e : e instanceof Error ? e.message : String(e), under: detail })
    } finally {
      setWorking(false)
    }
  }
  return (
    <Strip
      icon="clock"
      title={
        <>
          {blocked.scope === "weekly" ? "Weekly limit reached" : "5-hour limit reached"}
          {blocked.resets && <span className="muted"> · resets {blocked.resets}</span>}
        </>
      }
      detail={problem?.under === detail ? problem.text : detail}
    >
      {saved && (
        <button className="secondary" disabled={working} onClick={() => void goOn("reset")}>
          Use a saved reset
        </button>
      )}
      {offer === "turnOn" && (
        <button className="secondary" disabled={working} onClick={() => void goOn("credits")}>
          Turn on credits
        </button>
      )}
      {offer === "billing" && (
        <button className="secondary" onClick={() => void openUrl(BILLING_URL).catch(() => undefined)}>Open Billing</button>
      )}
      <button className="link" onClick={showAccount}>See usage</button>
    </Strip>
  )
}

/** The strip that explains why sending won't work now, or null. */
function useBanner(): React.ReactNode {
  const blocked = useBlocked()
  const status = useStore((s) => s.chat?.status)
  const offline = useStore((s) => s.offline)
  const account = useStore((s) => s.account)
  const live = account && !account.expired ? account : null
  const failed = status?.kind === "failed" ? status : null

  if (blocked) return <Blocked blocked={blocked} />
  if (offline || failed?.errorKind === "offline")
    return (
      <Strip icon="debug-disconnect" title="Can't reach Anysola. Check your connection.">
        <button className="secondary" onClick={() => void retryConnection()}>Retry</button>
      </Strip>
    )
  if (failed?.errorKind === "auth" && !account?.expired)
    return (
      <Strip icon="warning" title="Your sign-in has ended. Your sessions are kept.">
        <button className="secondary" onClick={() => void signOut(true)}>Sign in again</button>
      </Strip>
    )
  // Free plan, or a refusal of this account: sending needs a plan.
  if ((live && limitsView(live).needsPlan) || failed?.errorKind === "access")
    return (
      <Strip icon="lock" title={failed?.errorKind === "access" ? failed.error : NEEDS_PLAN}>
        <button className="secondary" onClick={() => void openUrl(PLANS_URL).catch(() => undefined)}>See plans</button>
      </Strip>
    )
  if (failed?.errorKind === "model")
    return (
      <Strip icon="warning" title={failed.error}>
        <button className="secondary" onClick={chooseModel}>Choose another model</button>
      </Strip>
    )
  return null
}

/** While credits pay past a full limit. Not a reason sending fails, so it stays out of `useBanner`. */
function Paying() {
  const account = useStore((s) => s.account)
  const paying = payingLine(account && !account.expired ? creditsOf(account) : null)
  if (!paying) return null
  return (
    <Strip icon="credit-card" title={<>Limit reached, going on with credits<span className="muted"> · {paying}</span></>}>
      <button className="link" onClick={showAccount}>See usage</button>
    </Strip>
  )
}

export function Banner() {
  // The window ends while the panel sits open: what stops or pays is read again then.
  const until = useStore((s) => fullUntil(s.account && !s.account.expired ? s.account : null))
  useEffect(() => {
    if (until === null) return
    let t: ReturnType<typeof setTimeout>
    // Past the server's few seconds of cache, then again while it still says full (a fast clock, no network yet).
    const read = (ms: number) => {
      t = setTimeout(() => {
        void loadAccount()
        read(20_000)
      }, Math.min(ms, 2 ** 31 - 1))
    }
    read(Math.max(0, until - Date.now()) + 6_000)
    return () => clearTimeout(t)
  }, [until])
  return <>{useBanner() ?? <Paying />}</>
}

/** The banner already says what a failed turn's error says: the line in the conversation is then left out. */
export function useBannered(): boolean {
  return useBanner() !== null
}

/** What the page has to say that is not an error of a turn. */
export function NoticeBar() {
  const notice = useStore((s) => s.notice)
  if (!notice) return null
  return (
    <div className="line muted banner" role="status">
      <Icon name="info" />
      <span className="selectable">{notice}</span>
      <button className="icon-button" aria-label="Dismiss" onClick={dismissNotice}><Icon name="close" /></button>
    </div>
  )
}
