import { useLayoutEffect, useRef, useState } from "react"
import type { FileDiff, Item } from "../../../desktop/src/bridge"
import { Icon } from "./Icon"
import { Markdown } from "./Markdown"
import { cancelQueued, type Chat } from "./store"
import { basename, openFile, plural } from "./util"

type Tool = Extract<Item, { kind: "tool" }>
type Block = { kind: "item"; item: Item } | { kind: "lookups"; tools: Tool[] }

const LOOKUP = new Set(["read", "list", "grep", "glob"])

/** Runs of reads and searches become one line ("Read 3 files"); everything else keeps its row. */
function blocks(items: Item[]): Block[] {
  const out: Block[] = []
  for (const item of items) {
    const last = out[out.length - 1]
    if (item.kind === "tool" && LOOKUP.has(item.name) && !item.child) {
      if (last?.kind === "lookups") last.tools.push(item)
      else out.push({ kind: "lookups", tools: [item] })
    } else out.push({ kind: "item", item })
  }
  return out.map((b) => (b.kind === "lookups" && b.tools.length === 1 ? { kind: "item", item: b.tools[0]! } : b))
}

export function Messages({ chat }: { chat: Chat }) {
  const list = blocks(chat.items)
  return (
    <>
      {list.map((b, i) =>
        b.kind === "lookups" ? <Lookups key={b.tools[0]!.id} tools={b.tools} directory={chat.directory} /> : <Row key={b.item.id + i} item={b.item} directory={chat.directory} />
      )}
      {chat.live.map((l) =>
        l.kind === "text" ? (
          <div className="msg assistant" key={l.key}>
            <Markdown text={l.text} directory={chat.directory} />
          </div>
        ) : null
      )}
      {chat.live.some((l) => l.kind === "reasoning") && (
        <div className="line muted">
          <Icon name="loading" spin /> Thinking
        </div>
      )}
      {chat.queued.map((q) => (
        <div className="msg user queued" key={q.id}>
          <div className="bubble">{q.text}</div>
          <div className="queued-bar">
            <span>Waits for this reply</span>
            <button className="link" onClick={() => void cancelQueued(q)}>
              Edit
            </button>
          </div>
        </div>
      ))}
    </>
  )
}

function Row({ item, directory }: { item: Item; directory: string }) {
  switch (item.kind) {
    case "user": {
      // The editor context the panel attached ("@file (lines a-b)" and a blank line) shows as a chip, not as text.
      const ctx = /^@(\S+)(?: \(lines (\d+)(?:-(\d+))?\))?\n\n([\s\S]*)$/.exec(item.text)
      const text = ctx ? ctx[4]! : item.text
      return (
        <div className="msg user">
          {ctx && (
            <button className="chip ctx" title={`Open ${ctx[1]}`} onClick={() => openFile(directory, ctx[1]!, Number(ctx[2] ?? 1))}>
              <Icon name={ctx[2] ? "selection" : "file"} />
              <span className="chip-text">
                {basename(ctx[1]!)}
                {ctx[2] && `:${ctx[2]}${ctx[3] ? `-${ctx[3]}` : ""}`}
              </span>
            </button>
          )}
          <div className="bubble">
            {text}
            {item.images > 0 && <div className="muted small">{plural(item.images, "image")}</div>}
          </div>
          {item.declined && <div className="muted small tag">Declined, not sent with the conversation</div>}
        </div>
      )
    }
    case "text":
      return (
        <div className="msg assistant">
          <Markdown text={item.text} directory={directory} />
        </div>
      )
    case "reasoning":
      return <Thinking text={item.text} />
    case "tool":
      return <ToolLine tool={item} directory={directory} />
    case "error":
      return (
        <div className="line problem">
          <Icon name="warning" />
          <span className="selectable">{item.message}</span>
        </div>
      )
    case "note":
      return (
        <div className={`line ${item.failed ? "problem" : "muted"}`}>
          <Icon name={item.failed ? "warning" : "info"} />
          <span className="selectable">{item.text}</span>
        </div>
      )
    case "imported":
      return <div className="line muted selectable">{item.text}</div>
  }
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div className="tool">
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} className="chev" />
        <Icon name="lightbulb" />
        <span className="verb">Thought</span>
      </button>
      {open && <div className="tool-body muted selectable pre">{text}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tool calls: one line each
// ---------------------------------------------------------------------------

const ICONS: Record<string, string> = {
  shell: "terminal",
  bash: "terminal",
  edit: "edit",
  write: "new-file",
  notebook: "notebook",
  read: "file",
  list: "list-tree",
  grep: "search",
  glob: "search",
  webfetch: "globe",
  websearch: "globe",
  task: "robot",
  subagent: "robot",
  todowrite: "checklist",
}

/** Present tense while it runs, past once it ended, and a failure's own word. */
const VERBS: Record<string, [string, string, string]> = {
  shell: ["Running", "Ran", "Command failed"],
  bash: ["Running", "Ran", "Command failed"],
  edit: ["Editing", "Edited", "Edit failed"],
  notebook: ["Editing", "Edited", "Edit failed"],
  write: ["Writing", "Wrote", "Write failed"],
  read: ["Reading", "Read", "Read failed"],
  list: ["Listing", "Listed", "List failed"],
  grep: ["Searching for", "Searched for", "Search failed"],
  glob: ["Searching for", "Searched for", "Search failed"],
  webfetch: ["Fetching", "Fetched", "Fetch failed"],
  websearch: ["Searching the web for", "Searched the web for", "Search failed"],
  task: ["Subagent", "Subagent", "Subagent failed"],
  subagent: ["Subagent", "Subagent", "Subagent failed"],
  todowrite: ["Updating the task list", "Updated the task list", "Task list failed"],
}

const FILE_TOOLS = new Set(["read", "write", "edit", "list", "notebook"])

function verb(t: Tool): string {
  const v = VERBS[t.name]
  const i = t.status === "error" ? 2 : t.status === "completed" ? 1 : 0
  if (v) return v[i]!
  return t.status === "error" ? `${t.name} failed` : t.status === "completed" ? `Used ${t.name}` : `Using ${t.name}`
}

const Counts = ({ add, del }: { add: number; del: number }) => (
  <span className="counts">
    {add > 0 && <span className="add">+{add}</span>}
    {del > 0 && <span className="del">−{del}</span>}
  </span>
)

function ToolLine({ tool: t, directory }: { tool: Tool; directory: string }) {
  const [open, setOpen] = useState(false)
  const running = t.status === "running" || t.status === "streaming"
  const files = t.files ?? []
  const add = files.reduce((n, f) => n + f.additions, 0)
  const del = files.reduce((n, f) => n + f.deletions, 0)
  const shell = t.name === "shell" || t.name === "bash"
  const hasBody = files.length > 0 || !!t.output.trim() || !!t.error || !!t.hooks?.length || (shell && !!t.target)
  const isFile = FILE_TOOLS.has(t.name) && !!t.target
  return (
    <div className={`tool ${t.status}`}>
      <div className="tool-row">
        <button className="tool-head" aria-expanded={hasBody ? open : undefined} disabled={!hasBody} onClick={() => setOpen(!open)}>
          <Icon name={hasBody ? (open ? "chevron-down" : "chevron-right") : "blank"} className="chev" />
          <Icon name={running ? "loading" : t.status === "error" ? "error" : (ICONS[t.name] ?? "tools")} spin={running} className={t.status === "error" ? "bad" : ""} />
          <span className="verb">{verb(t)}</span>
          {!isFile && t.target && <span className={`target ${shell ? "mono" : ""}`}>{t.target}</span>}
        </button>
        {isFile && (
          <button className="file-link target" title={`Open ${t.target}`} onClick={() => openFile(directory, t.target)}>
            {t.target}
          </button>
        )}
        {(add > 0 || del > 0) && <Counts add={add} del={del} />}
      </div>
      {open && hasBody && (
        <div className="tool-body">
          {shell && t.target && (
            <div className="mono pre cmd selectable">
              <span className="prompt">$ </span>
              {t.target}
            </div>
          )}
          {files.map((f) => (
            <Diff key={f.file} file={f} directory={directory} />
          ))}
          {t.output.trim() && !files.length && <pre className="out selectable">{t.output}</pre>}
          {t.error && <pre className="out bad selectable">{t.error}</pre>}
          {t.hooks?.map((h, i) => (
            <div className="line muted small" key={i}>
              <Icon name="info" /> {h.event}: {h.message}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Lookups({ tools, directory }: { tools: Tool[]; directory: string }) {
  const [open, setOpen] = useState(false)
  const running = tools.some((t) => t.status === "running" || t.status === "streaming")
  const reads = tools.filter((t) => t.name === "read" || t.name === "list").length
  const searches = tools.length - reads
  const parts = [
    reads && `${running ? "Reading" : "Read"} ${plural(reads, "file")}`,
    searches && `${running ? "Searching" : "Searched"} ${plural(searches, "pattern")}`,
  ].filter(Boolean)
  return (
    <div className="tool">
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} className="chev" />
        <Icon name={running ? "loading" : "eye"} spin={running} />
        <span className="verb">{parts.join(", ")}</span>
      </button>
      {open && (
        <div className="tool-body">
          {tools.map((t) => (
            <div className="lookup" key={t.id}>
              {FILE_TOOLS.has(t.name) ? (
                <button className="file-link" onClick={() => openFile(directory, t.target)}>
                  {t.target}
                </button>
              ) : (
                <span className="mono">{t.target}</span>
              )}
              {t.status === "error" && <span className="bad small"> failed</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// A patch, as the core writes it
// ---------------------------------------------------------------------------

export function Diff({ file, directory, compact = false }: { file: FileDiff; directory?: string; compact?: boolean }) {
  const lines = file.patch.split("\n")
  const start = lines.findIndex((l) => l.startsWith("@@"))
  const body = start < 0 ? [] : lines.slice(start).filter((l, i, all) => !(l === "" && i === all.length - 1))
  return (
    <div className={`diff ${compact ? "compact" : ""}`}>
      <div className="diff-head">
        {directory ? (
          <button className="file-link" onClick={() => openFile(directory, file.file)}>
            {file.file}
          </button>
        ) : (
          <span className="mono">{file.file}</span>
        )}
        {file.status !== "modified" && <span className="muted small"> {file.status}</span>}
        <Counts add={file.additions} del={file.deletions} />
      </div>
      <div className="diff-lines mono">
        {body.map((l, i) => {
          const c = l[0]
          if (c === "\\") return null
          const cls = l.startsWith("@@") ? "hunk" : c === "+" ? "ins" : c === "-" ? "del" : "ctx"
          return (
            <div className={`dl ${cls}`} key={i}>
              {cls === "hunk" ? (
                <span>⋯</span>
              ) : (
                <>
                  <span className="mark">{c === " " ? "" : c}</span>
                  <span>{l.slice(1) || " "}</span>
                </>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Keeps the end of the conversation in view while it grows, unless the reader scrolled up. */
export function useStick(deps: unknown[]) {
  const box = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  useLayoutEffect(() => {
    const el = box.current
    if (el && stuck.current) el.scrollTop = el.scrollHeight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  const onScroll = () => {
    const el = box.current
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }
  return { box, onScroll, stick: () => (stuck.current = true) }
}

export { basename }
