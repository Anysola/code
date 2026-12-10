import { useEffect, useRef, useState } from "react"
import type { Attachment, Context, MemoryFiles, MemoryScope, Todo } from "../../../desktop/src/bridge"
import { Icon } from "./Icon"
import { CopyButton, Markdown } from "./Markdown"
import { closeAside, compact, removeImage, type Aside } from "./store"

const dataUrl = (a: Attachment) => `data:${a.mime};base64,${a.data}`

/** The draft's images: a small preview each, with a button to take it out. */
export function Thumbs({ images }: { images: Attachment[] }) {
  if (images.length === 0) return null
  return (
    <div className="thumbs" role="list" aria-label="Attached images">
      {images.map((a, i) => (
        <span key={`${i}:${a.data.length}`} className="thumb" role="listitem" title={a.name}>
          <img src={dataUrl(a)} alt={a.name} />
          <button className="thumb-x" aria-label={`Remove ${a.name}`} title="Remove" onClick={() => removeImage(i)}>
            <Icon name="close" />
          </button>
        </span>
      ))}
    </div>
  )
}

/** A `/btw` side question over the box: the question, the answer (not part of the conversation), Copy and Close. */
export function AsideCard({ aside, directory, focusBox }: { aside: Aside; directory: string; focusBox: () => void }) {
  const close = () => {
    closeAside()
    focusBox()
  }
  return (
    <section
      className="aside"
      aria-label="Side question"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="aside-head">
        <Icon name="comment-discussion" />
        <span className="aside-q selectable" title={aside.question}>{aside.question}</span>
        {aside.state === "done" && aside.text && <CopyButton text={aside.text} label="Copy answer" />}
        <button className="icon-button" title="Close (Esc)" aria-label="Close" onClick={close}>
          <Icon name="close" />
        </button>
      </div>
      {aside.state === "loading" && (
        <div className="aside-body muted" role="status">
          <Icon name="loading" spin /> Answering
        </div>
      )}
      {aside.state === "done" && aside.text && (
        <div className="aside-body selectable">
          <Markdown text={aside.text} directory={directory} />
        </div>
      )}
      {aside.state === "error" && <div className="aside-body aside-error selectable">{aside.error}</div>}
    </section>
  )
}

const TASK_ICON: Record<string, string> = { completed: "pass-filled", in_progress: "loading~spin", cancelled: "circle-slash" }
const taskIcon = (status: string) => TASK_ICON[status] ?? "circle-large-outline"

/** The agent's task list: one line (the task in progress, "k of n done"); a click opens the whole list. */
export function Tasks({ todos }: { todos: Todo[] }) {
  const [open, setOpen] = useState(false)
  const left = todos.filter((t) => t.status !== "completed" && t.status !== "cancelled")
  if (left.length === 0) return null
  const done = todos.filter((t) => t.status === "completed").length
  const current = todos.find((t) => t.status === "in_progress") ?? left[0]!
  return (
    <div className="tasks">
      <button className="tasks-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <span className="tasks-title">Tasks</span> : <><Icon name={taskIcon(current.status)} /><span className="tasks-title trunc">{current.content}</span></>}
        <span className="muted small">{done} of {todos.length} done</span>
        <Icon name={open ? "chevron-down" : "chevron-up"} />
      </button>
      {open && (
        <ul className="tasks-list">
          {todos.map((t, i) => (
            <li key={i} className={`task ${t.status}`}>
              <Icon name={taskIcon(t.status)} />
              <span className="selectable">{t.content}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** How full the context is; from 80 % it warns and offers Compact. */
export function ContextMeter({ context, busy }: { context: Context | null; busy: boolean }) {
  if (!context || context.limit <= 0) return null
  const percent = Math.min(100, Math.round((context.tokens / context.limit) * 100))
  const full = percent >= 80
  const tokens = `${context.tokens.toLocaleString("en-US")} of ${context.limit.toLocaleString("en-US")} tokens`
  // One small control (the row is narrow in a side bar): from 80 % it compacts when clicked.
  return full ? (
    <button className="meter-ctx full" disabled={busy} title={`Context ${percent}% full (${tokens}). Click to compact: the conversation is summarized to free up context.`} aria-label={`Context ${percent}% full. Compact`} onClick={() => void compact()}>
      <Icon name="fold" />
      <span className="meter-pct">{percent}%</span>
    </button>
  ) : (
    <span className="meter-ctx" tabIndex={0} title={`Context ${percent}%: ${tokens}`} aria-label={`Context ${percent}%: ${tokens}`}>
      <span className="meter-pct">{percent}%</span>
    </span>
  )
}

/** `/memory <note>`: where the note goes. Esc cancels. */
export function MemoryChoice({ files, note, onPick, onCancel }: { files: MemoryFiles | null; note: string; onPick: (scope: MemoryScope) => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.querySelector<HTMLElement>("button")?.focus(), [files])
  const tilde = (p: string) => p.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|[A-Z]:\\Users\\[^\\]+)/i, "~")
  return (
    <div
      className="memory-ask"
      ref={box}
      role="group"
      aria-label="Add to memory"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault()
          const items = [...box.current!.querySelectorAll<HTMLElement>("button.memory-row")]
          const at = items.indexOf(document.activeElement as HTMLElement)
          items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
        }
      }}
    >
      <div className="memory-head">
        <Icon name="book" />
        <span className="trunc selectable" title={note}>Add “{note}” to</span>
        <button className="icon-button" title="Cancel (Esc)" aria-label="Cancel" onClick={onCancel}>
          <Icon name="close" />
        </button>
      </div>
      <button className="memory-row" disabled={!files} onClick={() => onPick("project")}>
        <span>This folder (AGENTS.md)</span>
        <span className="muted small path">{files ? tilde(files.project) : "Reading…"}</span>
      </button>
      <button className="memory-row" disabled={!files} onClick={() => onPick("personal")}>
        <span>Personal (all folders)</span>
        <span className="muted small path">{files ? tilde(files.personal) : "Reading…"}</span>
      </button>
    </div>
  )
}
