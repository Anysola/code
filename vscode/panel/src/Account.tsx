// Account and usage inside the chat panel: plan, the 5-hour and weekly limits, Code packs, saved resets, devices.
// The same facts as the desktop's Account and Usage pages (desktop/src/settings/account.tsx), on VS Code's theme.
import { useEffect, useRef, useState } from "react"

import type { Account as AccountData, CodePack, Device, Window as AccountWindow } from "../../../desktop/src/bridge"
import { CODE_PLACEHOLDER, GIFT_URL, leftLine, limitsView, modelNames, isPackOnly, NEEDS_PACK, PACK_USED_UP, packLow, packPercent, packsNoun, planName, PLANS_URL, savedResets, packsHint, showsIncluded } from "../../../desktop/src/tokens"
import { confirm, invoke, openUrl } from "./host"
import { NoticeBar } from "./Banner"
import { Icon } from "./Icon"
import { addPackCode, focusAddCode, loadAccount, setAccount, showChat, signOut, useStore } from "./store"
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

function Packs({ packs, free }: { packs: CodePack[]; free: boolean }) {
  const known = useStore((s) => s.info?.models)
  return (
    <Group title="Code packs" note={free ? `${packsNoun(packs)} for Anysola Code on the models named.` : `${packsNoun(packs)} for Anysola Code on the models named. Your plan's limits are used first where they cover the model.`}>
      {packs.map((p) => {
        const ends = p.expiresAt ? Date.parse(p.expiresAt) : null
        const names = modelNames(p.models, known).join(", ")
        return (
          <Row key={p.id} label={leftLine(p)} hint={[ends !== null ? `until ${day(ends)}` : "doesn't expire", names].filter(Boolean).join(" · ")}>
            <div className="meter-side">
              <Meter label={leftLine(p)} percent={packPercent(p)} warn={packLow(p)} />
            </div>
          </Row>
        )
      })}
    </Group>
  )
}

/** A code holder's way to more: a pack code typed here joins the packs this sign-in already holds. The used-up notes' "Add a code" focuses the box. */
function AddCode() {
  const ask = useStore((s) => s.addCode)
  const box = useRef<HTMLInputElement>(null)
  const [code, setCode] = useState("")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  useEffect(() => {
    if (ask > 0) box.current?.focus()
  }, [ask])
  const submit = async () => {
    if (!code.trim() || busy) return
    setBusy(true)
    setProblem(null)
    setAdded(null)
    try {
      const done = await addPackCode(code)
      setAdded(done.already ? "That code is already on this sign-in." : done.pack ? `Added: ${leftLine(done.pack)}.` : "Code added.")
      setCode("")
    } catch (e) {
      setProblem(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Group title="Add a code" note="Another pack for this sign-in. It adds to the packs below.">
      <form className="addcode" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <input
          ref={box}
          className="field mono"
          value={code}
          onChange={(e) => { setCode(e.target.value); setProblem(null); setAdded(null) }}
          placeholder={CODE_PLACEHOLDER}
          aria-label="Pack code"
          aria-invalid={problem !== null}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="secondary" disabled={!code.trim() || busy}>{busy ? "Adding…" : "Add"}</button>
      </form>
      {problem && <div className="line problem" role="alert"><Icon name="warning" /><span className="selectable">{problem}</span></div>}
      {added && <div className="muted small" role="status">{added}</div>}
    </Group>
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
      {bank.length === 0 && <Row label="No saved resets" hint="Using one clears your limit at once" />}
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
  const view = live ? limitsView(live) : { windows: true, resets: true, event: true, needsPack: false }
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
                {(!live || showsIncluded(live)) && <Row label="Anysola Code">{live ? live.included ? <span>Included</span> : <span className="bad">Not in this plan</span> : <span>…</span>}</Row>}
              </Group>
              {view.windows && (
                <Group title="Limits" note="Chat and Code share a 5-hour and a weekly limit.">
                  <Limit label="5-hour limit" w={live?.fiveHour ?? null} blocking={live?.blockedBy === "five_hour"} />
                  <Limit label="Weekly limit" w={live?.weekly ?? null} blocking={live?.blockedBy === "weekly"} />
                </Group>
              )}
              {view.needsPack && (
                <Group title="Anysola Code" note={live && isPackOnly(live) ? PACK_USED_UP : NEEDS_PACK}>
                  <div className="buttons">
                    {live?.holder ? (
                      <button className="secondary" onClick={focusAddCode}>Add a code</button>
                    ) : live && isPackOnly(live) ? (
                      <button className="secondary" onClick={() => void openUrl(GIFT_URL)}>Get or redeem a pack</button>
                    ) : (
                      <>
                        <button className="secondary" onClick={() => void openUrl(PLANS_URL)}>See plans</button>
                        <button className="secondary" onClick={() => void openUrl(GIFT_URL)}>Redeem a code</button>
                      </>
                    )}
                  </div>
                </Group>
              )}
              {live?.holder && <AddCode />}
              {live && live.packs.length > 0 && <Packs packs={live.packs} free={!view.windows} />}
              {live && isPackOnly(live) && (
                <Group title="Your packs">
                  <Row label="Your packs" hint={packsHint(live)}>
                    <button className="secondary" onClick={() => void openUrl(GIFT_URL)}>Open</button>
                  </Row>
                </Group>
              )}
              {view.event && live?.event && (
                <Group title="Running now">
                  <Row label={live.event.label} hint={`${live.event.mode === "unlimited" ? "Use isn't counted" : "Use counts at a lower rate"}${live.event.until ? ` until ${day(Date.parse(live.event.until))}` : ""}`} />
                </Group>
              )}
              {view.resets && live && <Resets account={live} />}
              <Devices />
            </>
          )}
          <section className="agroup">
            <div className="buttons">
              <button className="secondary" onClick={() => void signOut()}>Sign out</button>
            </div>
            <p className="muted small">{live?.holder ? "Keep your code: you need it to sign in again. Your sessions stay on this computer." : "Your sessions stay on this computer."}</p>
          </section>
        </div>
      </div>
      <NoticeBar />
    </div>
  )
}
