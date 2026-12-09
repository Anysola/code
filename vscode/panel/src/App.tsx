import { useRef, useState } from "react"

import { command, openUrl } from "./host"
import { Icon, Mark, Menu, MenuItem, Sep } from "./Icon"
import { Composer } from "./Composer"
import { FormCard, PermissionCard, QuestionCard } from "./Cards"
import { Messages, useStick } from "./Messages"
import { Outcome } from "./MessagesEnd"
import { AccountPage } from "./Account"
import { TrustCards } from "./Trust"
import { Banner, NoticeBar, useBannered } from "./Banner"
import { cancelSignIn, exportSession, importSession, openSession, packSignIn, showAccount, signIn, signOut, startNewSession, useStore } from "./store"
import { CODE_PLACEHOLDER, PRIVACY_URL, TERMS_URL } from "../../../desktop/src/tokens"
import { ago } from "./util"

const Dots = () => (
  <div className="dots" role="status" aria-label="Loading">
    <span />
    <span />
    <span />
  </div>
)

export function App() {
  const host = useStore((s) => s.host)
  const auth = useStore((s) => s.auth)
  const folder = useStore((s) => s.folder)
  const page = useStore((s) => s.page)
  if (host === "crashed") return <HostDown />
  if (host === "starting" || auth === "loading") return <Starting />
  if (auth === "out") return <SignIn />
  if (auth === "fault") return <Fault />
  if (!folder)
    return (
      <Center>
        <div className="lead">Open a folder to use Anysola Code.</div>
        <button className="primary" onClick={() => command("openFolder")}>Open Folder</button>
      </Center>
    )
  return page === "account" ? <AccountPage /> : <Chat />
}

const Center = ({ children }: { children: React.ReactNode }) => <div className="center">{children}</div>

/** Dots, and why it is taking long when the extension says (an update waiting for the old agent). */
function Starting() {
  const message = useStore((s) => (s.host === "starting" ? s.hostMessage : null))
  return (
    <Center>
      <Dots />
      {message && <div className="muted small">{message}</div>}
      {message && <button className="secondary" onClick={() => command("showLog")}>Show Log</button>}
    </Center>
  )
}

function HostDown() {
  const message = useStore((s) => s.hostMessage)
  return (
    <Center>
      <div className="lead">Anysola Code stopped.</div>
      {message && <div className="muted small selectable">{message}</div>}
      <div className="buttons">
        <button className="primary" onClick={() => command("restart")}>Restart</button>
        <button className="secondary" onClick={() => command("showLog")}>Show Log</button>
      </div>
    </Center>
  )
}

function Fault() {
  const note = useStore((s) => s.authNote)
  return (
    <Center>
      <div className="lead">Anysola Code can't open its data.</div>
      {note && <div className="muted small selectable">{note}</div>}
      <button className="secondary" onClick={() => command("showLog")}>Show Log</button>
    </Center>
  )
}

function SignIn() {
  const login = useStore((s) => s.login)
  const note = useStore((s) => s.authNote)
  const code = login && "code" in login ? login : null
  return (
    <Center>
      <div className="lead">Sign in to Anysola Code</div>
      {code ? (
        <>
          <div className="muted small">Enter this code on the page that opened:</div>
          <div className="devcode selectable" aria-label="Device code">{code.code}</div>
          <div className="buttons">
            <button className="primary" onClick={() => void import("./host").then((h) => h.openUrl(code.url))}>Open Page</button>
            <button className="secondary" onClick={() => void cancelSignIn()}>Cancel</button>
          </div>
          <div className="muted small"><Icon name="loading" spin /> Waiting for you to finish</div>
        </>
      ) : (
        <>
          <CodeForm disabled={!!login} />
          <div className="muted small">Have an Anysola subscription?</div>
          <button className="secondary" disabled={!!login} onClick={() => void signIn()}>Sign in with Anysola</button>
          {note && <div className="muted small selectable">{note}</div>}
        </>
      )}
    </Center>
  )
}

/** "I have a code": a pack's code alone signs in, with the Terms and Privacy Policy agreed to. */
function CodeForm({ disabled }: { disabled: boolean }) {
  const [code, setCode] = useState("")
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const box = useRef<HTMLInputElement>(null)
  const ready = code.trim() !== "" && agreed && !busy && !disabled
  const submit = () => {
    if (!ready) return
    setBusy(true)
    setProblem(null)
    void packSignIn(code).then((why) => {
      // Signed in: this page goes away, and the code with it.
      if (why === null) return
      setProblem(why)
      setBusy(false)
      box.current?.focus()
    })
  }
  const link = (url: string) => () => void openUrl(url).catch(() => undefined)
  return (
    <form className="codeform" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <label className="muted small" htmlFor="pack-code">I have a code</label>
      <input
        id="pack-code"
        ref={box}
        className="field mono"
        value={code}
        onChange={(e) => { setCode(e.target.value); setProblem(null) }}
        placeholder={CODE_PLACEHOLDER}
        autoFocus
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={problem !== null}
        disabled={disabled}
      />
      {problem && <div className="line problem" role="alert"><Icon name="warning" /><span className="selectable">{problem}</span></div>}
      <label className="option terms">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={disabled} />
        <span className="small">
          I agree to the <button type="button" className="link" onClick={link(TERMS_URL)}>Terms</button> and <button type="button" className="link" onClick={link(PRIVACY_URL)}>Privacy Policy</button>
        </span>
      </label>
      <button type="submit" className="primary" disabled={!ready}>{busy ? "Checking…" : "Continue"}</button>
    </form>
  )
}

function Chat() {
  const chat = useStore((s) => s.chat)
  const asks = useStore((s) => s.asks)
  const account = useStore((s) => s.account)
  const bannered = useBannered()
  const stick = useStick([chat?.items, chat?.live, chat?.status, asks, chat?.queued])
  if (!chat) return <Center><Dots /></Center>
  const empty = chat.items.length === 0 && chat.live.length === 0 && chat.sessionId === null
  const failed = chat.status.kind === "failed" ? chat.status.error : null
  const last = chat.items[chat.items.length - 1]
  const showFailed = failed && !bannered && !(last?.kind === "error" && last.message === failed)
  const working = chat.status.kind === "working" || chat.status.kind === "retrying"
  return (
    <div className="app">
      <TopBar />
      <div className="scroller" ref={stick.box} onScroll={stick.onScroll}>
        {chat.loading ? (
          <Dots />
        ) : empty ? (
          <div className="empty">
            <Mark className="mark" />
            <div className="empty-title">Anysola Code</div>
            <div>What should we do first? Ask about this folder or give a task.</div>
          </div>
        ) : (
          <div className="flow">
            <Messages chat={chat} />
            {asks.map((a) =>
              a.type === "permission" ? <PermissionCard key={a.requestId} p={a} /> : a.type === "question" ? <QuestionCard key={a.requestId} q={a} /> : <FormCard key={a.formId} f={a} />
            )}
            {chat.status.kind === "retrying" && (
              <div className="line muted"><Icon name="loading" spin /> Reconnecting, attempt {chat.status.attempt}</div>
            )}
            {working && chat.status.kind === "working" && chat.live.length === 0 && asks.length === 0 && (
              <div className="line muted"><Icon name="loading" spin /> Working</div>
            )}
            {showFailed && (
              <div className="line problem"><Icon name="warning" /><span className="selectable">{failed}</span></div>
            )}
            <Outcome chat={chat} />
          </div>
        )}
        {empty && asks.map((a) => (a.type === "form" ? <FormCard key={a.formId} f={a} /> : null))}
        <TrustCards />
        {stick.away && (
          <div className="jump-wrap">
            <button className={`jump ${stick.fresh ? "fresh" : ""}`} onClick={stick.stick}>
              <Icon name="arrow-down" /> {stick.fresh ? "New output" : "Jump to latest"}
            </button>
          </div>
        )}
      </div>
      {account?.expired && (
        <div className="line problem banner"><Icon name="warning" /> Your sign-in expired. <button className="link" onClick={() => void signOut(true)}>Sign in again</button></div>
      )}
      <Banner />
      <NoticeBar />
      <Composer />
    </div>
  )
}

function TopBar() {
  const chat = useStore((s) => s.chat)!
  const sessions = useStore((s) => s.sessions)
  return (
    <div className="topbar">
      <span className="trunc title" title={chat.title || "New session"}>{chat.title || "New session"}</span>
      <Menu title="Past sessions" align="right" wide trigger={<Icon name="history" />}>
        {(close) =>
          sessions.length === 0 ? (
            <div className="menu-empty">No sessions in this folder yet.</div>
          ) : (
            sessions.map((r) => (
              <MenuItem key={r.id} check={r.id === chat.sessionId} right={<span className="muted small">{ago(r.updated)}</span>} onClick={() => (close(), r.id !== chat.sessionId && void openSession(r))}>
                {r.title || "Untitled"}
              </MenuItem>
            ))
          )
        }
      </Menu>
      <button className="icon-button" title="New session" aria-label="New session" onClick={() => void startNewSession()}>
        <Icon name="add" />
      </button>
      <Menu title="More" align="right" trigger={<Icon name="ellipsis" />}>
        {(close) => (
          <>
            <MenuItem icon="account" hint="Plan, limits, Code packs, saved resets and devices" onClick={() => (close(), showAccount())}>Account and Usage</MenuItem>
            <MenuItem icon="settings-gear" hint="The Anysola Code settings of VS Code" onClick={() => (close(), command("openSettings"))}>Settings</MenuItem>
            <MenuItem icon="json" hint="The agent's config file: permissions, MCP servers, hooks, models" onClick={() => (close(), command("openConfig"))}>Open Config</MenuItem>
            <MenuItem icon="book" hint="What the agent is told in every folder" onClick={() => (close(), command("openInstructions"))}>Open Personal Instructions</MenuItem>
            <MenuItem icon="shield" hint="Forget the answers Always allow saved for this folder" onClick={() => (close(), command("managePermissions"))}>Manage Saved Permissions</MenuItem>
            <MenuItem icon="link-external" onClick={() => (close(), command("openTab"))}>Open in New Tab</MenuItem>
            <Sep />
            {chat.sessionId && <MenuItem icon="edit" hint="Give this session another title" onClick={() => (close(), command("renameSession", chat.sessionId!))}>Rename…</MenuItem>}
            {chat.sessionId && <MenuItem icon="export" hint="Save this session to a file" onClick={() => (close(), void exportSession())}>Export Session…</MenuItem>}
            <MenuItem icon="cloud-download" hint="Open a session saved in a file" onClick={() => (close(), void importSession())}>Import Session…</MenuItem>
            <Sep />
            <MenuItem icon="sign-out" onClick={() => (close(), void signOut())}>Sign out</MenuItem>
          </>
        )}
      </Menu>
    </div>
  )
}
