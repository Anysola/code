/**
 * The session header (title, folder, git, Review, the editor and the session's own menu), the
 * sidebar's fold button, and the small notices at the window's foot: Undo for a delete, "Updated
 * to X", and short confirmations; and the confirm before deleting a worktree's changes that aren't applied.
 */
import {
  ArrowUpRight,
  Code2,
  Copy,
  Ellipsis,
  FileDown,
  FolderClosed,
  FolderOpen,
  Globe,
  PanelLeft,
  Pencil,
  Plus,
  Terminal as TerminalIcon,
  Trash2,
  Wallet,
  X,
} from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import {
  answerDelete,
  askDelete,
  dismissUpdated,
  editBudget,
  flash,
  loadEditors,
  preferredEditor,
  RELEASES,
  reviewInstead,
  setReviewing,
  togglePreview,
  toggleSidebar,
  toggleTerminal,
  undoDelete,
  useChrome,
  type DeleteAsk,
} from "./chrome"
import { HeaderBudget, useWindows } from "./budget"
import { usePrefs } from "./prefs"
import { GitMenu, useChangeCounts } from "./review"
import { KEYS } from "./shortcuts"
import { PlaceLabel } from "./sidebar"
import {
  currentBridge,
  newSession,
  notify,
  openExternal,
  openInEditor,
  renameSession,
  reveal,
  useStore,
  useWorkDir,
  worktreeOf,
  type Open,
} from "./store"
import { btn, cn, Counts, MenuItem, MenuSeparator, Popover, sameFolder, TitleBar, Tooltip, useEscape } from "./ui"

/** A home folder as `~`. */
function tilde(path: string) {
  return path.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|[A-Z]:\\Users\\[^\\]+)/i, "~")
}

/** Saves a session as JSON where the user picks; the notice says where. */
export async function exportSession(directory: string, sessionId: string) {
  try {
    const path = await currentBridge().exportSession(directory, sessionId)
    if (path) notify(`Saved to ${tilde(path)}`)
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e))
  }
}

export function copyPath(directory: string) {
  navigator.clipboard.writeText(directory).then(
    () => flash("Path copied"),
    () => notify(`The path couldn’t be copied. It is ${directory}`)
  )
}

/** The editors, read once; the one files open in, or null when none was found. */
export function useEditor() {
  const editors = useChrome((c) => c.editors)
  // The preference picks among them; read as it changes.
  usePrefs((p) => p.general.editor)
  useEffect(() => void loadEditors(), [])
  return { editor: preferredEditor(editors), known: editors !== null }
}

/** Folds the sidebar away and back (Ctrl B). */
export function SidebarToggle({ hidden }: { hidden: boolean }) {
  return (
    <Tooltip label={hidden ? "Show sidebar" : "Hide sidebar"} keys={KEYS.sidebar}>
      <button
        type="button"
        onClick={() => toggleSidebar()}
        aria-label={hidden ? "Show sidebar" : "Hide sidebar"}
        aria-expanded={!hidden}
        className={btn("ghost", "sm", "text-muted", true)}
      >
        <PanelLeft className="size-4" strokeWidth={1.75} />
      </button>
    </Tooltip>
  )
}

/**
 * The header gives way, a step at a time, until the title has room beside its controls: first the
 * editor button keeps only its icon, then the folder goes, then the branch, the budget and
 * "Review changes" shorten, and last the editor button goes (the ⋯ menu has it). Measured, not by
 * the window's width: a long branch or a budget takes as much as a narrow window does.
 */
const TIGHTEST = 4
/** A long title counts as this wide: past it, it is cut before a control gives way. */
const TITLE_ROOM = 208
/** What the title keeps once the branch shortens too. */
const TITLE_LEAST = 96

/** How far the header has given way (0: all of it shows), settled before it is painted. */
function useFit(title: string, folder: string, renaming: boolean) {
  const bar = useRef<HTMLDivElement>(null)
  const left = useRef<HTMLDivElement>(null)
  const right = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState({ level: 0, n: 0 })
  // Anything that takes or gives room starts over from all of it.
  const again = useCallback(() => setFit((f) => ({ level: 0, n: f.n + 1 })), [])
  useLayoutEffect(again, [again, title, folder, renaming])
  useLayoutEffect(() => {
    const watch = new ResizeObserver((entries) => {
      // Starting over swaps buttons for their short forms and back: not under the keyboard's focus
      // because a count changed. It still gives way from where it is.
      if (entries.every((e) => e.target === right.current) && right.current?.contains(document.activeElement))
        setFit((f) => ({ ...f, n: f.n + 1 }))
      else again()
    })
    for (const el of [bar.current, right.current]) if (el) watch.observe(el)
    return () => watch.disconnect()
  }, [again])
  useLayoutEffect(() => {
    const l = left.current
    const r = right.current
    if (!l || !r || fit.level >= TIGHTEST) return
    const need =
      fit.level >= 3
        ? TITLE_LEAST
        : [...l.children].reduce((sum, el, i) => {
            const natural = el.scrollWidth
            return sum + (i === 0 ? (renaming ? 160 : Math.min(natural, TITLE_ROOM)) : 12 + natural)
          }, 0)
    if (l.clientWidth < need || r.scrollWidth > r.clientWidth) setFit((f) => ({ ...f, level: f.level + 1 }))
  }, [fit, renaming])
  return { bar, left, right, level: fit.level }
}

export function SessionHeader({ open }: { open: Open }) {
  const hidden = useChrome((c) => c.sidebarHidden)
  const terminalOpen = useChrome((c) => c.terminalOpen)
  const previewOpen = useChrome((c) => c.previewOpen)
  const { files, add, del } = useChangeCounts(open)
  const [renaming, setRenaming] = useState(false)
  const { bar, left, right, level } = useFit(open.title, open.directory, renaming)
  const narrow = level >= 3
  // A worktree session's files (the editor, the folder) are in its worktree.
  const place = useWorkDir(open)
  // Its files are gone: nothing to review there.
  const gone = useStore((s) => {
    const w = worktreeOf(s, open.sessionId)
    return w?.state === "discarded" || w?.state === "missing"
  })
  useEffect(() => setRenaming(false), [open.sessionId])
  return (
    <div ref={bar}>
      <TitleBar className={hidden ? "pl-2" : "pl-6"} controls>
        {hidden && (
          <div className="mr-3 flex shrink-0 items-center gap-0.5">
            <SidebarToggle hidden />
            <Tooltip label="New session" keys={KEYS.newSession}>
              <button
                type="button"
                onClick={() => void newSession()}
                aria-label="New session"
                className={btn("ghost", "sm", "text-muted", true)}
              >
                <Plus className="size-4" />
              </button>
            </Tooltip>
          </div>
        )}
        <div ref={left} className={cn("flex flex-1 items-center gap-3", narrow ? "min-w-24" : "min-w-0")}>
          {renaming && open.sessionId ? (
            <TitleInput open={open} onDone={() => setRenaming(false)} />
          ) : (
            <h1
              className="min-w-0 truncate text-sm font-medium"
              title={open.title}
            >
              {open.title}
            </h1>
          )}
          {level < 2 && (
            <span className="text-2xs flex max-w-48 shrink-0 items-center gap-1 text-muted" title={place}>
              <FolderClosed className="size-3 shrink-0" strokeWidth={1.75} />
              <span className="truncate">
                <PlaceLabel directory={open.directory} />
              </span>
            </span>
          )}
        </div>
        <div ref={right} className={cn("mr-2 ml-3 flex items-center gap-1", narrow ? "min-w-0" : "shrink-0")}>
          {level < TIGHTEST && <EditorButton directory={place} compact={level >= 1} />}
          <Tooltip label={terminalOpen ? "Hide terminal" : "Show terminal"} keys={KEYS.terminal}>
            <button
              type="button"
              onClick={() => toggleTerminal()}
              aria-label={terminalOpen ? "Hide terminal" : "Show terminal"}
              aria-pressed={terminalOpen}
              className={btn("ghost", "sm", cn("shrink-0", terminalOpen ? "bg-default/45 text-foreground" : "text-muted"), true)}
            >
              <TerminalIcon className="size-4" strokeWidth={1.75} />
            </button>
          </Tooltip>
          <Tooltip label={previewOpen ? "Hide preview" : "Show preview"} keys={KEYS.preview}>
            <button
              type="button"
              onClick={() => togglePreview()}
              aria-label={previewOpen ? "Hide preview" : "Show preview"}
              aria-pressed={previewOpen}
              className={btn("ghost", "sm", cn("shrink-0", previewOpen ? "bg-default/45 text-foreground" : "text-muted"), true)}
            >
              <Globe className="size-4" strokeWidth={1.75} />
            </button>
          </Tooltip>
          <GitMenu open={open} compact={narrow} />
          <HeaderBudget open={open} compact={narrow} />
          {files > 0 &&
            !gone &&
            (narrow ? (
              <Tooltip label="Review changes" keys={KEYS.review}>
                <button
                  onClick={() => setReviewing(true)}
                  aria-label={`Review changes, ${add} lines added, ${del} removed`}
                  className={btn("ghost", "sm", "shrink-0 text-muted")}
                >
                  <Counts add={add} del={del} />
                </button>
              </Tooltip>
            ) : (
              <button onClick={() => setReviewing(true)} className={btn("ghost", "sm", "shrink-0 gap-2 text-muted")}>
                <Counts add={add} del={del} />
                Review changes
              </button>
            ))}
          <SessionMenu open={open} onRename={() => setRenaming(true)} />
        </div>
      </TitleBar>
    </div>
  )
}

function TitleInput({ open, onDone }: { open: Open; onDone: () => void }) {
  const row = useStore((s) => s.sessions.find((r) => r.id === open.sessionId))
  return (
    <input
      autoFocus
      defaultValue={open.title}
      aria-label="Session name"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => {
        const title = e.currentTarget.value.trim()
        onDone()
        if (row && title && title !== open.title) void renameSession(row, title)
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur()
        if (e.key === "Escape") {
          // Leaves the field only; nothing else takes this Escape.
          e.preventDefault()
          e.stopPropagation()
          e.currentTarget.value = open.title
          e.currentTarget.blur()
        }
      }}
      className="h-7 min-w-40 flex-1 rounded-md bg-default px-2 text-sm font-medium outline-none focus-visible:status-focused-field"
    />
  )
}

/** "Open in VS Code" (the folder in the preferred editor), else "Open folder". */
function EditorButton({ directory, compact }: { directory: string; compact: boolean }) {
  const scratch = useStore((s) => s.scratch)
  const { editor, known } = useEditor()
  if (sameFolder(directory, scratch) || !known) return null
  const label = editor ? `Open in ${editor.name}` : "Open folder"
  const run = () => (editor ? void openInEditor(directory) : void reveal(directory))
  const Icon = editor ? Code2 : FolderOpen
  if (compact)
    return (
      <Tooltip label={label}>
        <button type="button" onClick={run} aria-label={label} className={btn("ghost", "sm", "shrink-0 text-muted", true)}>
          <Icon className="size-4" strokeWidth={1.75} />
        </button>
      </Tooltip>
    )
  return (
    <button type="button" onClick={run} className={btn("ghost", "sm", "shrink-0 gap-1.5 text-muted")}>
      <Icon className="size-3.5" strokeWidth={1.75} />
      {label}
    </button>
  )
}

/** The session's own menu: the sidebar row's actions, here where the session is. */
function SessionMenu({ open, onRename }: { open: Open; onRename: () => void }) {
  const files = useWorkDir(open)
  const [show, setShow] = useState(false)
  const close = useCallback(() => setShow(false), [])
  const scratch = useStore((s) => s.scratch)
  const row = useStore((s) => s.sessions.find((r) => r.id === open.sessionId) ?? null)
  const budget = useStore((s) => (open.sessionId ? (s.usage[open.sessionId]?.budget ?? null) : null))
  const windows = useWindows()
  const { editor } = useEditor()
  const own = sameFolder(open.directory, scratch)
  const go = (f: () => void) => () => {
    close()
    f()
  }
  return (
    <div className="relative shrink-0">
      <Tooltip label="Session actions">
        <button
          type="button"
          onClick={() => setShow(!show)}
          aria-label="Session actions"
          aria-haspopup="menu"
          aria-expanded={show}
          className={btn("ghost", "sm", "text-muted", true)}
        >
          <Ellipsis className="size-4" />
        </button>
      </Tooltip>
      <Popover open={show} onClose={close} side="bottom" align="end" menu label="Session actions" className="w-60">
        {open.sessionId && (
          <MenuItem onSelect={go(onRename)}>
            <Pencil className="size-3.5 text-muted" /> Rename
          </MenuItem>
        )}
        {!own && editor && (
          <MenuItem onSelect={go(() => void openInEditor(files))}>
            <Code2 className="size-3.5 text-muted" /> Open in {editor.name}
          </MenuItem>
        )}
        {!own && (
          <MenuItem onSelect={go(() => void reveal(files))}>
            <FolderOpen className="size-3.5 text-muted" /> Open folder
          </MenuItem>
        )}
        <MenuItem onSelect={go(() => copyPath(files))}>
          <Copy className="size-3.5 text-muted" /> Copy path
        </MenuItem>
        {open.sessionId && (
          <MenuItem onSelect={go(() => void exportSession(open.directory, open.sessionId!))}>
            <FileDown className="size-3.5 text-muted" /> Export…
          </MenuItem>
        )}
        {open.sessionId && windows && (
          // After the menu has gone and given focus back, or the popover would close at once.
          <MenuItem onSelect={go(() => setTimeout(() => editBudget(true), 0))}>
            <Wallet className="size-3.5 text-muted" /> {budget === null ? "Set budget…" : "Change budget…"}
          </MenuItem>
        )}
        {row && (
          <>
            <MenuSeparator />
            <MenuItem danger onSelect={go(() => void askDelete([row]))}>
              <Trash2 className="size-3.5" /> Delete
            </MenuItem>
          </>
        )}
      </Popover>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Deleting a worktree's work
// ---------------------------------------------------------------------------

function files(n: number) {
  return `${n} changed file${n === 1 ? "" : "s"}`
}

/**
 * Before deleting sessions whose worktrees hold changes not applied to the main folder: what
 * goes with them, and for one session the way to keep it (Review & apply).
 */
export function DeleteConfirm() {
  const ask = useChrome((c) => c.deleteAsk)
  if (!ask) return null
  return <DeleteAsking key={ask.rows.map((r) => r.id).join()} ask={ask} />
}

function DeleteAsking({ ask }: { ask: DeleteAsk }) {
  const panel = useRef<HTMLDivElement>(null)
  const cancel = useCallback(() => answerDelete(false), [])
  useEscape(panel, cancel)
  useEffect(() => panel.current?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus(), [])
  const one = ask.rows.length === 1 && ask.lost.length === 1 ? ask.lost[0] : null
  const n = ask.rows.length
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-6" onClick={cancel}>
      <div
        ref={panel}
        role="alertdialog"
        aria-labelledby="delete-title"
        aria-describedby="delete-detail"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl bg-overlay p-5"
      >
        <h2 id="delete-title" className="text-sm font-medium">
          {one ? "Delete this session?" : `Delete ${n} session${n === 1 ? "" : "s"}?`}
        </h2>
        {one ? (
          <p id="delete-detail" className="text-dense mt-1.5 text-muted">
            Deletes the worktree and branch <span className="font-mono [overflow-wrap:anywhere] text-foreground/85">{one.row.worktree?.branch}</span>
            {one.files === null
              ? ". Its changes couldn’t be counted, so some may not be applied."
              : ` with ${files(one.files)} that ${one.files === 1 ? "isn’t" : "aren’t"} applied.`}
          </p>
        ) : (
          <>
            <p id="delete-detail" className="text-dense mt-1.5 text-muted">
              {ask.lost.length === 1 ? "This worktree has" : "These worktrees have"} changes that aren’t applied. Deleting removes{" "}
              {ask.lost.length === 1 ? "it and its branch" : "them and their branches"}.
            </p>
            <ul className="mt-3 flex max-h-44 flex-col gap-0.5 overflow-y-auto">
              {ask.lost.map(({ row, files: count }) => (
                <li key={row.id} className="text-dense flex min-w-0 items-baseline gap-3 rounded-md bg-default/30 px-2.5 py-1.5">
                  <span className="min-w-0 flex-1 truncate" title={row.title}>
                    {row.title}
                  </span>
                  <span className="text-2xs shrink-0 text-muted tabular-nums">
                    {count === null ? "Changes not counted" : `${count} file${count === 1 ? "" : "s"} not applied`}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button data-cancel onClick={cancel} className={btn("ghost", "sm")}>
            Cancel
          </button>
          {one && (
            <button onClick={() => void reviewInstead(one.row)} className={btn("secondary", "sm")}>
              Review & apply
            </button>
          )}
          <button onClick={() => answerDelete(true)} className={btn("danger-soft", "sm")}>
            {n === 1 ? "Delete" : `Delete ${n}`}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// The window's foot
// ---------------------------------------------------------------------------

/** Undo for a delete, "Updated to X", and short confirmations, at the window’s foot. */
export function Toasts() {
  const deleting = useChrome((c) => c.deleting)
  const updated = useChrome((c) => c.updated)
  const note = useChrome((c) => c.flash)
  if (!deleting && !updated && !note) return null
  const n = deleting?.rows.length ?? 0
  // In the window's foot column (app.tsx), under the notice.
  return (
    <>
      {deleting && (
        <Toast>
          <span className="min-w-0 truncate">
            {n === 1 ? `Deleted “${deleting.rows[0].title}”` : `Deleted ${n} sessions`}
          </span>
          <button onClick={undoDelete} className={btn("secondary", "sm", "shrink-0")}>
            Undo
          </button>
        </Toast>
      )}
      {updated && (
        <Toast>
          <span className="min-w-0 truncate">Updated to {updated}</span>
          <button
            onClick={() => {
              dismissUpdated()
              openExternal(RELEASES)
            }}
            className={btn("secondary", "sm", "shrink-0 gap-1")}
          >
            What’s new
            <ArrowUpRight className="size-3.5" />
          </button>
          <button onClick={dismissUpdated} aria-label="Dismiss" className="shrink-0 text-muted hover:text-foreground">
            <X className="size-4" />
          </button>
        </Toast>
      )}
      {note && <Toast plain>{note.text}</Toast>}
    </>
  )
}

function Toast({ children, plain = false }: { children: ReactNode; plain?: boolean }) {
  return (
    <div
      className={cn(
        "text-dense pointer-events-auto flex max-w-md min-w-0 items-center gap-3 rounded-xl bg-popover pl-4",
        plain ? "py-2.5 pr-4" : "py-2 pr-2"
      )}
    >
      {children}
    </div>
  )
}
