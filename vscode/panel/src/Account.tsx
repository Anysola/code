// Account and usage inside the chat panel: plan, the 5-hour and weekly limits, saved resets, devices.
// The same facts as the desktop's Account and Usage pages (desktop/src/settings/account.tsx), on VS Code's theme.
import { useEffect, useState } from "react"

import type { Account as AccountData, Credits as CreditsOf, Device, Window as AccountWindow } from "../../../desktop/src/bridge"
import { BILLING_URL, CREDITS_PRICE, creditsLine, creditsOf, limitsView, NEEDS_PLAN, planName, PLANS_URL, savedResets } from "../../../desktop/src/tokens"
import { confirm, invoke, openUrl } from "./host"
import { NoticeBar } from "./Banner"
import { Icon } from "./Icon"
import { chooseCredits, loadAccount, setAccount, showChat, signOut, useStore } from "./store"
import { ago, until } from "./util"

type Live = Extract<AccountData, { expired: false }>

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e))

function Meter({ label, percent, warn }: { label: string; percent: number; warn: boolean }) {
  return (
    <div className="meter" role="meter" aria-label={label} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
      <div className={warn ? "fill warn" : "fill"} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  )
}

function Row({ label, hint, children }: { label: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="arow">
      <div className="arow-text">
        <div className="trunc2">{label}</div>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

const Group = ({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) => (
  <section className="agroup">
    <h2>{title}</h2>
    {note && <p className="muted small">{note}</p>}
    {children}
  </section>
)

function Limit({ label, w, blocking }: { label: string; w: AccountWindow | null; blocking: boolean }) {
  const resets = w ? until(w.resetsAt) : null
  return (
    <Row
      label={label}
      hint={!w ? "Not reported for this plan" : blocking ? <span className="bad">Full. Requests wait until it resets{resets ? ` ${resets}` : ""}.</span> : resets ? `Resets ${resets}` : undefined}
    >
      {w && (
        <div className="meter-side">
          <Meter label={label} percent={w.percent} warn={w.percent >= 90} />
          <span className="pct">{Math.round(w.percent)}%</span>
        </div>
      )}
    </Row>
  )
}

function Resets({ account }: { account: Live }) {
  const [error, setError] = useState<string | null>(null)
  // Every one held; "Use" spends the one the server offers first, or its reason shows instead.
  const { held: bank, next: soonest, waiting } = savedResets(account)
  const redeem = async () => {
    if (!soonest) return
    setError(null)
    const both = soonest.scope === "both"
    // The one the server offers first is spent: said, with its date, before it is.
    const ok = await confirm(both ? "Reset your 5-hour and weekly limits now?" : "Reset your 5-hour limit now?", "Use Reset", `${soonest.expiresAt ? `Uses the saved reset that expires ${day(Date.parse(soonest.expiresAt))}` : "Uses the saved reset that doesn't expire"}. This cannot be undone.`)
    if (!ok) return
    try {
      setAccount(await invoke<AccountData>("limits_redeem"))
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Group title="Saved resets">
      {bank.length === 0 && <Row label="No saved resets" />}
      {bank.map((r) => (
        <Row key={r.id} label={r.scope === "both" ? "Resets 5-hour and weekly limits" : "Resets the 5-hour limit"} hint={(r.expiresAt ? `Expires ${day(Date.parse(r.expiresAt))}` : "Doesn't expire") + (r.keptBecause ? " · Kept for later" : "")} />
      ))}
      {soonest && (
        <div className="buttons">
          <button className="secondary" onClick={() => void redeem()}>Use a reset</button>
        </div>
      )}
      {!soonest && waiting && <Row label="Kept for later" hint={waiting} />}
      {error && <div className="line problem"><Icon name="warning" /><span className="selectable">{error}</span></div>}
    </Group>
  )
}

/** Going on with loaded credits once a limit is full; packs and the monthly cap are on the web. */
function Credits({ credits }: { credits: CreditsOf }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const change = async () => {
    setBusy(true)
    setError(null)
    try {
      await chooseCredits(!credits.on)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group title="Credits">
      <Row label={`Keep going past my limits: ${credits.on ? "on" : "off"}`} hint={`Once a limit is full, at ${CREDITS_PRICE}`}>
        <button className="secondary" role="switch" aria-checked={credits.on} aria-label="Keep going past my limits" disabled={busy} onClick={() => void change()}>{credits.on ? "Turn off" : "Turn on"}</button>
      </Row>
      <Row label={creditsLine(credits)}>
        <button className="link" onClick={() => void openUrl(BILLING_URL).catch(() => undefined)}>Open Billing</button>
      </Row>
      {error && <div className="line problem" role="alert"><Icon name="warning" /><span className="selectable">{error}</span></div>}
    </Group>
  )
}

function Devices() {
  const [list, setList] = useState<Device[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    invoke<Device[]>("devices").then(setList, (e) => setError(message(e)))
  }, [])
  const revoke = async (d: Device) => {
    setError(null)
    const ok = await confirm(d.kind === "ci" ? "Revoke this token?" : `Sign out ${d.name}?`, "Revoke", d.kind === "ci" ? `${d.name} stops working at once.` : "That device has to sign in again.")
    if (!ok) return
    try {
      setList(await invoke<Device[]>("device_revoke", { id: d.id }))
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <Group title={`Signed in${list ? ` (${list.length})` : ""}`}>
      {!list && !error && <div className="muted small">Loading…</div>}
      {list?.length === 0 && <Row label="Nothing is signed in" />}
      {list &&
        [...list]
          .sort((a, b) => Number(b.current) - Number(a.current))
          .map((d) => {
            const used = d.lastUsedAt ? `Used ${ago(Date.parse(d.lastUsedAt))}` : "Never used"
            const expires = d.expiresAt ? ` · Expires ${day(Date.parse(d.expiresAt))}` : ""
            return (
              <Row key={d.id} label={<>{d.name}{d.kind === "ci" && <span className="tag-ci">CI token</span>}</>} hint={d.current ? d.client : `${d.client} · ${used}${expires}`}>
                {d.current ? <span className="muted small">This device</span> : <button className="secondary" onClick={() => void revoke(d)}>Revoke</button>}
              </Row>
            )
          })}
      {error && <div className="line problem"><Icon name="warning" /><span className="selectable">{error}</span></div>}
    </Group>
  )
}

export function AccountPage() {
  const account = useStore((s) => s.account)
  useEffect(() => {
    void loadAccount()
  }, [])
  const live = account && !account.expired ? account : null
  const view = live ? limitsView(live) : { windows: true, resets: true, event: true, needsPlan: false }
  return (
    <div className="app">
      <div className="topbar">
        <button className="icon-button" title="Back to the chat" aria-label="Back to the chat" onClick={showChat}>
          <Icon name="arrow-left" />
        </button>
        <span className="trunc title">Account and Usage</span>
      </div>
      <div className="scroller">
        <div className="page">
          {account?.expired ? (
            <Group title="Account">
              <Row label="Your sign-in expired" hint="Sign in again to see your plan, devices and usage">
                <button className="primary" onClick={() => void signOut(true)}>Sign in</button>
              </Row>
            </Group>
          ) : (
            <>
              <Group title="Account">
                <Row label="Plan">
                  <span>{live ? (planName(live) ?? "No plan") : "…"}</span>
                </Row>
                <Row label="Anysola Code">{live ? live.included ? <span>Included</span> : <span className="bad">Not in this plan</span> : <span>…</span>}</Row>
              </Group>
              {view.windows && (
                <Group title="Limits" note="Chat and Code share a 5-hour and a weekly limit.">
                  <Limit label="5-hour limit" w={live?.fiveHour ?? null} blocking={live?.blockedBy === "five_hour"} />
                  <Limit label="Weekly limit" w={live?.weekly ?? null} blocking={live?.blockedBy === "weekly"} />
                </Group>
              )}
              {view.needsPlan && (
                <Group title="Anysola Code" note={NEEDS_PLAN}>
                  <div className="buttons">
                    <button className="secondary" onClick={() => void openUrl(PLANS_URL)}>See plans</button>
                  </div>
                </Group>
              )}
              {view.event && live?.event && (
                <Group title="Running now">
                  <Row label={live.event.label} hint={`${live.event.mode === "unlimited" ? "Use isn't counted" : "Use counts at a lower rate"}${live.event.until ? ` until ${day(Date.parse(live.event.until))}` : ""}`} />
                </Group>
              )}
              {view.resets && live?.credits && <Credits credits={{ ...live.credits, paying: !!creditsOf(live)?.paying }} />}
              {view.resets && live && <Resets account={live} />}
              <Devices />
            </>
          )}
          <section className="agroup">
            <div className="buttons">
              <button className="secondary" onClick={() => void signOut()}>Sign out</button>
            </div>
            <p className="muted small">Your sessions stay on this computer.</p>
          </section>
        </div>
      </div>
      <NoticeBar />
    </div>
  )
}
