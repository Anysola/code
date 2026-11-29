import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { invoke } from "./host"
import { Icon, Menu, MenuItem, Sep } from "./Icon"
import {
  compact,
  addEditor,
  dismissEditor,
  editorKey,
  interrupt,
  pickMode,
  pickModel,
  send,
  rememberText,
  restoredText,
  setDraftText,
  showAccount,
  useStore,
  type PickedMode,
} from "./store"
import { basename, dirname, until } from "./util"

const MODES: { id: PickedMode; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Ask before every edit and command" },
  { id: "edits", label: "Edits", hint: "Edit files without asking; ask before commands" },
  { id: "auto", label: "Auto", hint: "Run without asking, except where a rule says to ask or refuse" },
  { id: "plan", label: "Plan", hint: "Read and plan; change nothing until you approve" },
]

/** What the caret is typing: a `/` command at the start of the message, or an `@` mention. */
function mentionAt(text: string, caret: number): { kind: "/" | "@"; query: string; start: number } | null {
  const before = text.slice(0, caret)
  const slash = /^\/(\S*)$/.exec(before)
  if (slash) return { kind: "/", query: slash[1]!, start: 0 }
  const at = /(^|\s)@(\S*)$/.exec(before)
  return at ? { kind: "@", query: at[2]!, start: before.length - at[2]!.length - 1 } : null
}

function rank(paths: string[], query: string): string[] {
  const q = query.toLowerCase()
  if (!q) return paths.slice(0, 8)
  const scored: [number, string][] = []
  for (const p of paths) {
    const lower = p.toLowerCase()
    const name = basename(p).toLowerCase()
    const at = lower.indexOf(q)
    if (at < 0) continue
    scored.push([name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2 + at / 1000 + p.length / 10000, p])
  }
  return scored.sort((a, b) => a[0] - b[0]).slice(0, 8).map((s) => s[1])
}

type Row = { key: string; icon: string; name: string; detail: string; insert?: string; run?: () => void }

const ACTIONS: Row[] = [{ key: "a:compact", icon: "fold", name: "compact", detail: "Summarize the conversation to free up context", run: () => void compact() }]

export function Composer() {
  const chat = useStore((s) => s.chat)!
  const info = useStore((s) => s.info)
  const mode = useStore((s) => s.mode)
  const editor = useStore((s) => s.editor)
  const dismissed = useStore((s) => s.dismissed)
  const sentEditor = useStore((s) => s.sentEditor)
  const optIn = useStore((s) => s.optIn)
  const draft = useStore((s) => s.draft)
  const account = useStore((s) => s.account)
  const palette = useStore((s) => s.palette)
  const settings = useStore((s) => s.settings)
  // A hidden page is not kept alive: what was being typed comes back with the page.
  const [text, setTextNow] = useState(restoredText)
  const setText = (t: string) => {
    setTextNow(t)
    rememberText(t)
  }
  const [caret, setCaret] = useState(0)
  const [paths, setPaths] = useState<string[]>([])
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState<number | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const loaded = useRef(0)

  // A mention from the editor, or a message that never went, arrives as the draft.
  const seen = useRef(draft.n)
  useEffect(() => {
    if (draft.n === seen.current) return
    seen.current = draft.n
    setText(draft.text)
    box.current?.focus()
    requestAnimationFrame(() => box.current?.setSelectionRange(draft.text.length, draft.text.length))
  }, [draft])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 232)}px`
  }, [text])

  const typed = mentionAt(text, caret)
  useEffect(() => {
    if (typed?.kind !== "@" || Date.now() - loaded.current < 30_000) return
    loaded.current = Date.now()
    void invoke<string[]>("project_files", { directory: chat.directory }).then(setPaths, () => setPaths([]))
  }, [typed?.kind, typed?.start, chat.directory])
  const rows = useMemo<Row[]>(() => {
    if (!typed) return []
    if (typed.kind === "@")
      return rank(paths, typed.query).map((p) => ({ key: p, icon: p.endsWith("/") ? "folder" : "file", name: basename(p.replace(/\/$/, "")) + (p.endsWith("/") ? "/" : ""), detail: dirname(p.replace(/\/$/, "")), insert: p.endsWith("/") ? `@${p}` : `@${p} ` }))
    const all: Row[] = [
      ...ACTIONS,
      ...(palette?.commands ?? []).map((c) => ({ key: `c:${c.name}`, icon: "terminal", name: c.name, detail: c.description ?? "", insert: `/${c.name} ` })),
      ...(palette?.skills ?? []).map((k) => ({ key: `s:${k.name}`, icon: "sparkle", name: k.name, detail: k.description ?? "", insert: `@${k.name} ` })),
    ]
    const q = typed.query.toLowerCase()
    return all.filter((r) => r.name.toLowerCase().includes(q)).sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))).slice(0, 8)
  }, [typed?.kind, typed?.query, paths, palette])
  const menu = typed !== null && closed !== typed.start && rows.length > 0
  useEffect(() => setActive(0), [typed?.query, typed?.kind])

  const running = chat.status.kind === "working" || chat.status.kind === "retrying"
  const key = editorKey(editor)
  const chip = settings.attachEditorContext && key && key !== dismissed
  // A file outside the folder, or a key or credentials file, only goes when the user adds it.
  const held = !!chip && !editor.auto && optIn !== key
  const attach = !!chip && !held && key !== sentEditor

  const pick = (r: Row) => {
    if (!typed) return
    if (r.run) {
      setText("")
      r.run()
      return
    }
    const insert = r.insert ?? ""
    const next = text.slice(0, typed.start) + insert + text.slice(caret)
    setText(next)
    const at = typed.start + insert.length
    requestAnimationFrame(() => {
      box.current?.focus()
      box.current?.setSelectionRange(at, at)
      setCaret(at)
    })
  }

  /** The `+` and `/` buttons type the trigger, which opens the same menu. */
  const trigger = (ch: "@" | "/") => {
    const el = box.current
    const at = el?.selectionStart ?? text.length
    const pad = ch === "@" && at > 0 && !/\s$/.test(text.slice(0, at)) ? " " : ""
    if (ch === "/" && text.trim()) return el?.focus()
    const next = text.slice(0, at) + pad + ch + text.slice(at)
    setText(next)
    setClosed(null)
    const pos = at + pad.length + 1
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(pos, pos)
      setCaret(pos)
    })
  }

  const submit = () => {
    if (!text.trim()) return
    void send(text, attach)
    setText("")
    setDraftText("")
  }

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (menu) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        pick(rows[Math.min(active, rows.length - 1)]!)
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        setClosed(typed!.start)
        return
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      submit()
    } else if (e.key === "Escape" && running) {
      e.preventDefault()
      void interrupt()
    }
  }

  const model = info?.models.find((m) => m.id === info.modelId)
  const hint = useMemo(() => {
    if (!account || account.expired) return null
    const w = [
      { name: "5-hour limit", w: account.fiveHour },
      { name: "Weekly limit", w: account.weekly },
    ]
      .filter((x) => x.w && x.w.percent >= 80)
      .sort((a, b) => b.w!.percent - a.w!.percent)[0]
    if (!w) return null
    const reset = until(w.w!.resetsAt)
    return `${w.name} ${Math.round(w.w!.percent)}%${reset ? `, resets ${reset}` : ""}`
  }, [account])

  return (
    <div className="composer">
      {hint && (
        <button className="usage" title="Account and usage" onClick={showAccount}>
          <Icon name="warning" /> {hint}
        </button>
      )}
      <div className="compose-box">
        {menu && (
          <div className="mentions" role="listbox">
            {rows.map((r, i) => (
              <button
                key={r.key}
                role="option"
                aria-selected={i === active}
                className={`mention ${i === active ? "on" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(r)
                }}
              >
                <Icon name={r.icon} />
                <span className="mention-name">{typed!.kind === "/" ? (r.key.startsWith("s:") ? `@${r.name}` : `/${r.name}`) : r.name}</span>
                <span className={`mention-dir ${typed!.kind === "@" ? "path" : ""}`}>{r.detail}</span>
              </button>
            ))}
          </div>
        )}
        {chip && (
          <div className="chips">
            <span className={`chip ${held ? "held" : attach ? "" : "sent"}`} title={`${editor.file}${editor.selection ? ` · lines ${editor.selection.start}-${editor.selection.end}` : ""}${attach ? "" : " (already in this conversation)"}`}>
              <Icon name={editor.selection ? "selection" : "file"} />
              <span className="chip-text">
                {basename(editor.file!)}
                {editor.selection && `:${editor.selection.start}${editor.selection.end > editor.selection.start ? `-${editor.selection.end}` : ""}`}
              </span>
              {held && (
                <button className="chip-add" title="This file is outside the folder or may hold secrets: add it to the message" onClick={addEditor}>
                  + add
                </button>
              )}
              <button className="chip-x" aria-label="Don't attach this file" title="Don't attach" onClick={dismissEditor}>
                <Icon name="close" />
              </button>
            </span>
          </div>
        )}
        <textarea
          ref={box}
          rows={2}
          value={text}
          placeholder="Ask Anysola Code…"
          aria-label="Message"
          onChange={(e) => {
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            setClosed(null)
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKey}
        />
        <div className="compose-row">
          <button className="icon-button" title="Add a file (@)" aria-label="Add a file" onClick={() => trigger("@")}>
            <Icon name="add" />
          </button>
          <button className="icon-button slash" title="Commands and skills (/)" aria-label="Commands and skills" onClick={() => trigger("/")}>
            /
          </button>
          {info && info.models.length > 0 && (
            <Menu up title="Model and effort" className="model" trigger={<><span className="trunc">{model?.name ?? info.model ?? "Model"}{info.variant ? ` · ${info.variant[0]!.toUpperCase()}${info.variant.slice(1)}` : ""}</span><Icon name="chevron-down" /></>}>
              {(close) => (
                <>
                  {info.models.map((m) => (
                    <MenuItem key={m.id} check={m.id === info.modelId} hint={m.note ?? undefined} onClick={() => (close(), void pickModel(m.id))}>
                      {m.name}
                    </MenuItem>
                  ))}
                  {model && model.efforts.length > 0 && (
                    <>
                      <Sep />
                      <div className="menu-label">Effort</div>
                      {model.efforts.map((x) => (
                        <MenuItem key={x} check={info.variant === x} onClick={() => (close(), void pickModel(model.id, x))}>
                          {x}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </>
              )}
            </Menu>
          )}
          <span className="spacer" />
          <Menu up align="right" title="Mode" className="mode" trigger={<><span>{MODES.find((m) => m.id === mode)?.label}</span><Icon name="chevron-down" /></>}>
            {(close) =>
              MODES.map((m) => (
                <MenuItem key={m.id} check={m.id === mode} hint={m.hint} right={<span className="muted small">{m.hint.split(";")[0]}</span>} onClick={() => (close(), void pickMode(m.id))}>
                  {m.label}
                </MenuItem>
              ))
            }
          </Menu>
          <button
            className={`send ${running ? "stop" : ""}`}
            title={running ? "Stop (Esc)" : "Send (Enter)"}
            aria-label={running ? "Stop" : "Send"}
            disabled={running ? chat.stopping : !text.trim()}
            onClick={() => (running && !text.trim() ? void interrupt() : submit())}
          >
            <Icon name={running && !text.trim() ? "debug-stop" : "arrow-up"} />
          </button>
        </div>
      </div>
    </div>
  )
}
