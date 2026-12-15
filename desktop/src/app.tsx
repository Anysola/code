import { ArrowDown, X } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { AsideCard } from "./aside"
import { askDiscard, checkUpdated, resumeDeletes, setReviewing, useChrome } from "./chrome"
import { Composer, Tasks } from "./composer"
import { BackgroundRow, Banner, CloseConfirm, ContextMeter, FaultScreen, ForkNote, QueueChips, WorktreeStrip } from "./conversation"
import { FormCard } from "./form-card"
import { HandoffDialog } from "./handoff"
import { TrustCards } from "./hooks-card"
import { DeleteConfirm, SessionHeader, SidebarToggle, Toasts } from "./header"
import { DiscardConfirm, Review } from "./review"
import { Settings, sectionLabel } from "./settings"
import { ShortcutsSheet, useShortcuts } from "./shortcuts"
import { Sidebar } from "./sidebar"
import { closePeek, dismissNotice, openSettings, start, useStore, type Open, type Peek } from "./store"
import { Palette } from "./palette"
import { PreviewPanel } from "./preview"
import { TerminalDrawer } from "./terminal"
import { Transcript } from "./transcript"
import { btn, cn, folderKey, sameFolder, Spinner, TitleBar, Tooltip, useEscape } from "./ui"
import { Home, NewSessionStart, SignIn } from "./welcome"
import { FooterPlace, WorktreeProgress } from "./worktree"

export function App() {
  const auth = useStore((s) => s.auth)
  const settings = useStore((s) => s.settings)
  const sidebarHidden = useChrome((c) => c.sidebarHidden)
  const fault = useStore((s) => s.fault)
  useEffect(() => {
    void start()
  }, [])
  useEffect(() => {
    if (auth !== "signed-in") return
    void checkUpdated()
    void resumeDeletes()
  }, [auth])
  useShortcuts()
  if (auth === "checking") return <div className="h-full bg-background" />
  // The app's own data can't be opened: signing in wouldn't help.
  if (fault) return <FaultScreen fault={fault} />
  if (auth === "signed-out")
    return (
      <>
        <SignIn />
        <ShortcutsSheet />
      </>
    )
  return (
    <div className="relative h-full bg-background">
      {/* Settings covers the window; the session stays as it was (scroll, draft, open panels). */}
      <div className="flex h-full" inert={settings !== null} aria-hidden={settings !== null || undefined}>
        {!sidebarHidden && <Sidebar />}
        <Main />
      </div>
      {settings && <Settings section={settings} />}
      {/* Notices and toasts share one column under the title bar: they never overlap, and never cover the message box. */}
      <div
        className="pointer-events-none fixed inset-x-0 top-14 z-30 flex flex-col items-center gap-2 px-6"
        role="status"
        aria-live="polite"
      >
        <Notice />
        <Toasts />
      </div>
      <ShortcutsSheet />
      <Palette />
      <DeleteConfirm />
      <CloseConfirm />
      <HandoffDialog />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function Main() {
  const open = useStore((s) => s.open)
  const reviewing = useChrome((c) => c.reviewing)
  const sidebarHidden = useChrome((c) => c.sidebarHidden)
  const discarding = useChrome((c) => c.discarding)
  useEffect(() => {
    setReviewing(false)
    askDiscard(false)
  }, [open?.sessionId])
  return (
    <main
      className={cn(
        "relative m-2 flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-surface/40",
        !sidebarHidden && "ml-0"
      )}
    >
      {open ? (
        <>
          <SessionHeader open={open} />
          <div className="flex min-h-0 flex-1">
            <div className="@container flex min-w-0 flex-1 flex-col">
              <Conversation open={open} />
              <div className="mx-auto w-full max-w-(--conversation-width) px-4 pb-5 @xl:px-8">
                <BackgroundRow open={open} />
                <Tasks todos={open.todos} />
                <Banner open={open} />
                <WorktreeStrip open={open} />
                <ForkNote open={open} />
                <QueueChips open={open} />
                <AsideCard open={open} />
                <Composer open={open} />
                <div className="mt-2 flex items-center gap-3 px-2">
                  <Place open={open} />
                  <ContextMeter open={open} />
                </div>
              </div>
              <TerminalDrawer open={open} />
            </div>
            <PreviewPanel />
          </div>
          {reviewing && <Review open={open} onClose={() => setReviewing(false)} />}
          {discarding && <DiscardConfirm open={open} />}
          <PeekSheet />
        </>
      ) : (
        <>
          <TitleBar className={sidebarHidden ? "pl-2" : undefined} controls>
            {sidebarHidden && <SidebarToggle hidden />}
          </TitleBar>
          <Home />
        </>
      )}
    </main>
  )
}

function Place({ open }: { open: Open }) {
  const scratch = useStore((s) => s.scratch)
  return <FooterPlace open={open} label={sameFolder(open.directory, scratch) ? "No project · runs in the app’s own folder" : open.directory} />
}

/** The last jump request a conversation took (a view opened later doesn't take it again). */
let jumped = 0

function Conversation({ open }: { open: Open }) {
  const all = useStore((s) => s.permissions)
  const permissions = useMemo(() => all.filter((p) => p.rootId === open.sessionId), [all, open.sessionId])
  const asked = useStore((s) => s.questions)
  const questions = useMemo(() => asked.filter((q) => q.rootId === open.sessionId), [asked, open.sessionId])
  const pendingForms = useStore((s) => s.forms)
  // A form belongs to a folder: it shows in whichever session of that folder is open.
  const forms = useMemo(() => pendingForms.filter((f) => sameFolder(f.directory, open.directory)), [pendingForms, open.directory])
  // What a project's files want to run, waiting for an answer: their card counts as output, so
  // the view follows it.
  useStore((s) => s.trust[folderKey(open.directory)]?.filter((i) => i.decision === null).length ?? 0)
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  /** Away from the bottom; `fresh` once output arrived since. */
  const [away, setAway] = useState<{ fresh: boolean } | null>(null)
  const size = useRef(0)
  const top = useRef(0)
  /** Until when a jump's own scrolling runs: it isn't the reader coming back to the bottom. */
  const jumping = useRef(0)
  // A chat opens at its latest turn and follows new output while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (stick.current) el.scrollTop = el.scrollHeight
    else if (el.scrollHeight > size.current + 4) setAway((a) => (a && !a.fresh ? { fresh: true } : a))
    size.current = el.scrollHeight
  })
  useEffect(() => {
    stick.current = true
    setAway(null)
  }, [open.sessionId])
  // The composer grows (lines, images) and the area shrinks, or a row grows on its own (a tool's
  // input being written): stay at the bottom if there.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
      else if (el.scrollHeight > size.current + 4) setAway((a) => (a && !a.fresh ? { fresh: true } : a))
      size.current = el.scrollHeight
    })
    watch.observe(el)
    if (el.firstElementChild) watch.observe(el.firstElementChild)
    return () => watch.disconnect()
  }, [])
  const jump = () => {
    const el = ref.current
    if (!el) return
    stick.current = true
    setAway(null)
    el.scrollTo({ top: el.scrollHeight, behavior: document.documentElement.hasAttribute("data-reduce-motion") ? "auto" : "smooth" })
  }
  // Go to message (the palette, Ctrl Shift ↑/↓): the view lets go of the bottom and moves there.
  const request = useChrome((c) => c.jump)
  useEffect(() => {
    const el = ref.current
    // A request is taken once, by the view open when it was made.
    if (!request || !el || request.n <= jumped) return
    jumped = request.n
    // This conversation's own messages only: a subagent's sheet shows messages too.
    const anchors = [...el.querySelectorAll<HTMLElement>("[data-message]")]
    const top = (a: HTMLElement) => a.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    // Where the reader is: where a jump puts a message (16 px under the top edge), so the one just
    // jumped to counts as here and the next press moves on.
    const at = el.scrollTop + 16
    let target: HTMLElement | undefined
    if (request.to === "previous") target = anchors.filter((a) => top(a) < at - 1).pop()
    else if (request.to === "next") {
      target = anchors.find((a) => top(a) > at + 1)
      // Past the last message: back to the latest output.
      if (!target) return jump()
    } else target = anchors.find((a) => a.dataset.message === request.to)
    if (!target) return
    stick.current = false
    jumping.current = Date.now() + 800
    setAway((a) => a ?? { fresh: false })
    const calm = document.documentElement.hasAttribute("data-reduce-motion")
    el.scrollTo({ top: Math.max(0, top(target) - 16), behavior: calm ? "auto" : "smooth" })
    // A moment of the hover tone on the message, so the eye finds it.
    const bubble = target.querySelector<HTMLElement>("[data-bubble]") ?? target
    bubble.setAttribute("data-jumped", "")
    const t = setTimeout(() => bubble.removeAttribute("data-jumped"), 1200)
    return () => {
      clearTimeout(t)
      bubble.removeAttribute("data-jumped")
    }
    // Each request once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n])
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget
          // Only the reader scrolling up lets go of the bottom: a row that grew between the
          // follow and this event is output, not the reader moving away.
          const up = el.scrollTop < top.current - 1
          top.current = el.scrollTop
          if (Date.now() < jumping.current) return
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) stick.current = true
          else if (up) stick.current = false
          setAway((a) => (stick.current ? null : (a ?? { fresh: false })))
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto max-w-(--conversation-width) px-8 pt-6 pb-8">
          {open.loading ? (
            <div className="flex justify-center pt-16">
              <Spinner />
            </div>
          ) : !open.sessionId && open.items.length === 0 && open.live.length === 0 && open.status.kind === "idle" ? (
            <>
              <NewSessionStart open={open} />
              <TrustCards directory={open.directory} className="mt-6 flex flex-col gap-5" />
              {forms.length > 0 && (
                <div className="mt-6 flex flex-col gap-5">
                  {forms.map((f) => (
                    <FormCard key={f.formId} form={f} />
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <Transcript open={open} permissions={permissions} questions={questions} forms={forms} />
              <WorktreeProgress open={open} />
            </>
          )}
        </div>
      </div>
      {away && !open.loading && (
        <button
          onClick={jump}
          className={btn("secondary", "sm", "absolute bottom-3 left-1/2 z-10 -translate-x-1/2 gap-1.5 bg-overlay")}
        >
          <ArrowDown className="size-3.5" />
          {away.fresh ? "New output" : "Jump to latest"}
        </button>
      )}
    </div>
  )
}

/** A subagent's transcript, read-only, over the session that ran it. */
function PeekSheet() {
  const peek = useStore((s) => s.peek)
  if (!peek) return null
  return <Peeking peek={peek} />
}

function Peeking({ peek }: { peek: Peek }) {
  const panel = useRef<HTMLDivElement>(null)
  useEscape(panel, closePeek)
  const view: Open = {
    key: "peek",
    directory: peek.directory,
    sessionId: peek.sessionId,
    title: peek.title,
    items: peek.items,
    live: [],
    info: null,
    status: { kind: "idle" },
    loading: peek.loading,
    revert: null,
    todos: [],
    lastAgent: null,
    queued: [],
    context: null,
    background: [],
    stopping: false,
    started: null,
  }
  return (
    <div ref={panel} className="absolute inset-0 z-10 flex justify-end bg-scrim" onClick={closePeek}>
      <aside
        className="flex h-full w-[min(44rem,92%)] flex-col bg-overlay"
        onClick={(e) => e.stopPropagation()}
        aria-label="Subagent"
      >
        <div className="flex h-12 shrink-0 items-center gap-3 px-5">
          <span className="text-2xs text-muted">Subagent</span>
          <span className="min-w-0 truncate text-sm font-medium">{peek.title}</span>
          <span className="ml-auto">
            <Tooltip label="Close" keys="Esc">
              <button onClick={closePeek} className={btn("ghost", "sm", "text-muted", true)} aria-label="Close">
                <X className="size-4" />
              </button>
            </Tooltip>
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          {peek.loading ? (
            <div className="flex justify-center pt-16">
              <Spinner />
            </div>
          ) : (
            <Transcript open={view} permissions={[]} questions={[]} readOnly />
          )}
        </div>
      </aside>
    </div>
  )
}

function Notice() {
  const notice = useStore((s) => s.notice)
  const link = useStore((s) => s.noticeLink)
  if (!notice) return null
  return (
    <div className="text-dense pointer-events-auto flex w-max max-w-md items-start gap-3 rounded-xl bg-popover px-4 py-3">
      <span className="flex max-h-40 min-w-0 flex-1 flex-col items-start gap-2 overflow-y-auto">
        <span className="select-text">{notice}</span>
        {link && (
          <button
            onClick={() => {
              dismissNotice()
              openSettings(link)
            }}
            className={btn("secondary", "sm", "shrink-0")}
          >
            Open {sectionLabel(link)}
          </button>
        )}
      </span>
      <Tooltip label="Dismiss" side="top">
        <button onClick={dismissNotice} className="text-muted hover:text-foreground" aria-label="Dismiss">
          <X className="size-4" />
        </button>
      </Tooltip>
    </div>
  )
}
