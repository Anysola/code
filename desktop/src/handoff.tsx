import { Check, FileText, FolderOpen, FolderPlus } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import type { Handoff, HandoffPlan, HandoffTarget } from "./bridge"
import { acceptHandoff, dismissHandoff, pickFolder, planHandoff, retryHandoff, useStore } from "./store"
import { btn, cn, Spinner, useEscape } from "./ui"

/** The folder new hand-offs went into last (their parent). */
const PARENT_KEY = "anysola.handoffParent"

function lastParent(home: string) {
  try {
    return localStorage.getItem(PARENT_KEY) || home
  } catch {
    return home
  }
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** A home folder reads as `~`. */
function tilde(path: string, home: string) {
  return home && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)) ? `~${path.slice(home.length)}` : path
}

/**
 * "Open in Code" from Chat: what came, where it goes, and nothing written until the user says
 * so. Cancel (or Escape) drops it.
 */
export function HandoffDialog() {
  const handoff = useStore((s) => s.handoff)
  if (!handoff) return null
  return <Shown handoff={handoff} />
}

function Frame({ label, children, onCancel }: { label: string; children: React.ReactNode; onCancel: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  useEscape(panel, onCancel)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-6">
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} className="flex max-h-full w-full max-w-md flex-col rounded-2xl bg-overlay p-5">
        {children}
      </div>
    </div>
  )
}

function Shown({ handoff }: { handoff: Handoff }) {
  const cancel = useCallback(() => void dismissHandoff(), [])
  if (handoff.stage === "ready") return <Ready key={handoff.id} handoff={handoff} />
  if (handoff.stage === "fetching" || handoff.stage === "writing")
    return (
      <Frame label="Opening from Chat" onCancel={cancel}>
        <div className="text-dense flex items-center gap-2.5">
          <Spinner />
          <span>{handoff.stage === "fetching" ? "Getting the conversation from Anysola Chat…" : "Writing the files…"}</span>
        </div>
        {handoff.stage === "fetching" && (
          <div className="mt-5 flex justify-end">
            <button onClick={cancel} className={btn("ghost", "sm")} autoFocus>
              Cancel
            </button>
          </div>
        )}
      </Frame>
    )
  return (
    <Frame label="Can’t open from Chat" onCancel={cancel}>
      <h2 className="text-sm font-medium">Can’t open this from Chat</h2>
      <p className="text-dense mt-1.5 text-muted">{handoff.message}</p>
      <div className="mt-5 flex items-center justify-end gap-2">
        <button onClick={cancel} className={btn("ghost", "sm")} autoFocus>
          Close
        </button>
        {handoff.stage === "failed" && handoff.retry && (
          <button onClick={() => void retryHandoff(handoff.id)} className={btn("primary", "sm")}>
            Try again
          </button>
        )}
      </div>
    </Frame>
  )
}

type Ready = Extract<Handoff, { stage: "ready" }>

function Ready({ handoff }: { handoff: Ready }) {
  const [kind, setKind] = useState<"new" | "existing">("new")
  const [parent, setParent] = useState(() => lastParent(handoff.home))
  const [name, setName] = useState(handoff.folderName)
  const [existing, setExisting] = useState<string | null>(null)
  const [plan, setPlan] = useState<HandoffPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)
  const cancel = useCallback(() => {
    if (!writing) void dismissHandoff()
  }, [writing])

  const target: HandoffTarget | null =
    kind === "new" ? (name.trim() ? { kind: "new", parent, name: name.trim() } : null) : existing ? { kind: "existing", folder: existing } : null
  const targetKey = JSON.stringify(target)

  // The names as they would be written now: a taken one shows its new number.
  useEffect(() => {
    setPlan(null)
    setError(null)
    if (!target) return
    let live = true
    const timer = setTimeout(() => {
      planHandoff(handoff.id, target).then(
        (p) => live && setPlan(p),
        (e) => live && setError(e instanceof Error ? e.message : String(e))
      )
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff.id, targetKey])

  const choose = async (forNew: boolean) => {
    const picked = await pickFolder()
    if (!picked) return
    if (forNew) {
      setParent(picked)
      setKind("new")
    } else {
      setExisting(picked)
      setKind("existing")
    }
  }

  const open = async () => {
    if (!target || !plan || writing) return
    setWriting(true)
    const failed = await acceptHandoff(handoff.id, target)
    if (failed) {
      setWriting(false)
      setError(failed)
      return
    }
    if (target.kind === "new")
      try {
        localStorage.setItem(PARENT_KEY, target.parent)
      } catch {
        // Not kept.
      }
  }

  const rows = [
    { name: plan?.transcript ?? "CHAT.md", taken: "CHAT.md", from: null, bytes: handoff.transcriptBytes, transcript: true },
    ...handoff.files.map((f, i) => ({ name: plan?.files[i] ?? f.name, taken: f.name, from: f.renamedFrom, bytes: f.bytes, transcript: false })),
  ]

  return (
    <Frame label="Open in Code" onCancel={cancel}>
      <h2 className="text-sm font-medium">Open in Code</h2>
      <p className="text-dense mt-1 truncate text-muted" title={handoff.conversationTitle}>
        {handoff.conversationTitle || handoff.title}
      </p>
      <p className="text-dense mt-0.5 truncate text-muted" title={handoff.fromName ?? undefined}>
        {handoff.fromName ? `From ${handoff.fromName} in Anysola Chat` : "From Anysola Chat"}
      </p>
      <p className="text-dense mt-2 text-muted">
        Only open hand-offs you started yourself. The files and CHAT.md are written by that conversation.
      </p>

      <ul className="mt-3 flex max-h-40 flex-col gap-0.5 overflow-y-auto" aria-label="Files">
        {rows.map((r, i) => (
          <li key={i} className="text-dense flex min-w-0 items-baseline gap-2 rounded-md bg-default/30 px-2.5 py-1.5">
            <FileText className="size-3.5 shrink-0 self-center text-muted" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={r.from ? `${r.name}, from ${r.from}` : r.name}>
              {r.name}
              {r.name !== r.taken ? (
                <span className="text-muted"> ({r.taken} is taken)</span>
              ) : (
                r.from && <span className="text-muted"> (was {r.from})</span>
              )}
            </span>
            <span className="text-2xs shrink-0 text-muted tabular-nums">{r.transcript ? `Conversation · ${size(r.bytes)}` : size(r.bytes)}</span>
          </li>
        ))}
      </ul>

      <div role="radiogroup" aria-label="Where it goes" className="mt-4 flex flex-col gap-1">
        <Choice on={kind === "new"} onPick={() => setKind("new")} icon={<FolderPlus className="size-3.5" strokeWidth={1.75} />} title="New folder">
          <div className="mt-1.5 flex items-center gap-1.5">
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setKind("new")
              }}
              aria-label="Folder name"
              spellCheck={false}
              className="text-dense h-7 min-w-0 flex-1 rounded-lg bg-field px-2.5 font-mono text-xs outline-none focus-visible:status-focused-field"
            />
          </div>
          <div className="text-2xs mt-1 flex min-w-0 items-center gap-1.5 text-muted">
            <span className="min-w-0 truncate" title={parent}>
              in {tilde(parent, handoff.home)}
            </span>
            <button onClick={() => void choose(true)} className="shrink-0 underline-offset-2 hover:text-foreground hover:underline">
              Change
            </button>
          </div>
        </Choice>
        <Choice
          on={kind === "existing"}
          onPick={() => (existing ? setKind("existing") : void choose(false))}
          icon={<FolderOpen className="size-3.5" strokeWidth={1.75} />}
          title="A folder I pick"
        >
          {existing && (
            <div className="text-2xs mt-1 flex min-w-0 items-center gap-1.5 text-muted">
              <span className="min-w-0 truncate" title={existing}>
                {tilde(existing, handoff.home)}
              </span>
              <button onClick={() => void choose(false)} className="shrink-0 underline-offset-2 hover:text-foreground hover:underline">
                Change
              </button>
            </div>
          )}
        </Choice>
      </div>

      <p className={cn("text-2xs mt-3 min-h-4", error ? "text-danger" : "text-muted")} role={error ? "alert" : undefined}>
        {error ??
          (plan
            ? `${plan.create ? "Creates" : "Adds to"} ${tilde(plan.folder, handoff.home)}. Nothing there is overwritten; the session starts with a draft you send.`
            : "")}
      </p>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button onClick={cancel} disabled={writing} className={btn("ghost", "sm")}>
          Cancel
        </button>
        <button onClick={() => void open()} disabled={!plan || writing} className={btn("primary", "sm")} autoFocus>
          {writing && <Spinner className="text-current" />}
          Open in Code
        </button>
      </div>
    </Frame>
  )
}

function Choice({
  on,
  onPick,
  icon,
  title,
  children,
}: {
  on: boolean
  onPick: () => void
  icon: React.ReactNode
  title: string
  children?: React.ReactNode
}) {
  return (
    <div className={cn("rounded-lg px-2.5 py-2", on ? "bg-default/50" : "hover:bg-default-hover")}>
      <button role="radio" aria-checked={on} onClick={onPick} className="text-dense flex w-full items-center gap-2 text-left focus-visible:status-focused-field">
        <span className="flex size-4 shrink-0 items-center justify-center">{on ? <Check className="size-3.5" /> : icon}</span>
        <span>{title}</span>
      </button>
      {children && <div className="pl-6">{children}</div>}
    </div>
  )
}
