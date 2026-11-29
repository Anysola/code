import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { hasPackLeft, leftLine, limitsView, packLow, tokensLeft } from "../../../desktop/src/tokens"
import { useBlocked } from "./Banner"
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
  setUnsent,
  showAccount,
  takeFocus,
  takeOps,
  useStore,
  type DraftOp,
  type PickedMode,
} from "./store"
import { mentionAt, mentionOf, applyDraft } from "./logic"
import { basename, dirname, until } from "./util"

const MODES: { id: PickedMode; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Ask before every edit and command" },
  { id: "edits", label: "Edits", hint: "Edit files without asking; ask before commands" },
  { id: "auto", label: "Auto", hint: "Run without asking, except where a rule says to ask or refuse" },
  { id: "plan", label: "Plan", hint: "Read and plan; change nothing until you approve" },
]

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
  const ops = useStore((s) => s.ops)
  const unsent = useStore((s) => s.unsent)
  const focus = useStore((s) => s.focus)
  const pickModelSignal = useStore((s) => s.pickModel)
  const blocked = useBlocked()
  const account = useStore((s) => s.account)
  const palette = useStore((s) => s.palette)
  const settings = useStore((s) => s.settings)
  // A hidden page is not kept alive: what was being typed comes back with the page.
  const [text, setTextNow] = useState(restoredText)
  // The box is the one writer of its text: `textRef` is always what is in it now, whatever a render saw.
  const textRef = useRef(text)
  const setText = (t: string) => {
    textRef.current = t
    setTextNow(t)
    rememberText(t)
  }
  const [caret, setCaretState] = useState(0)
  // The caret is kept in a ref too, written synchronously: two ops queued together (a mention, then another) must not read a stale DOM selection.
  const caretRef = useRef(0)
  const setCaret = (at: number) => {
    caretRef.current = at
    setCaretState(at)
  }
  const [paths, setPaths] = useState<string[]>([])
  const [active, setActive] = useState(0)
  const [closed, setClosed] = useState<number | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const loaded = useRef(0)
  // Whether the user has put a caret in this box: a mention goes there, else at the end.
  const touched = useRef(false)

  const putCaret = (at: number) => {
    touched.current = true
    setCaret(at)
    requestAnimationFrame(() => box.current?.setSelectionRange(at, at))
  }
  /** What arrived for the box (a mention, a message that never went, a queued message taken back) joins what is typed; it never replaces it. */
  const apply = (op: DraftOp) => {
    const el = box.current
    const r = applyDraft(textRef.current, touched.current ? caretRef.current : null, op.kind, op.text)
    if (r.unsent !== undefined) return setUnsent(r.unsent)
    if (r.text !== textRef.current) {
      setText(r.text)
      putCaret(r.caret)
    }
    el?.focus()
  }
  // Also what arrived while the box was not on the page (the account page, the page starting).
  useEffect(() => {
    for (const op of takeOps()) apply(op)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ops])

  // Focus: a fresh chat, a command that opens the chat, "New session".
  useEffect(() => {
    // Only an explicit request: a restored side-bar view must not take the focus at start-up.
    if (takeFocus()) box.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])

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
      return rank(paths, typed.query).map((p) => ({ key: p, icon: p.endsWith("/") ? "folder" : "file", name: basename(p.replace(/\/$/, "")) + (p.endsWith("/") ? "/" : ""), detail: dirname(p.replace(/\/$/, "")), insert: p.endsWith("/") ? mentionOf(p).replace(/"$/, "") : `${mentionOf(p)} ` }))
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

  // The first message is making its session: a second one waits, and its text stays in the box.
  const waiting = chat.sessionId === null && chat.creating
  const submit = () => {
    if (!text.trim() || waiting) return
    void send(text, attach)
    setText("")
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

  // What the button does: with text in the box a running turn gets it queued; with none, Stop.
  const stops = running && !text.trim()
  const label = stops
    ? { name: "Stop", title: chat.stopping ? "Stopping…" : "Stop (Esc)" }
    : running
      ? { name: "Queue message", title: waiting ? "Waiting for the first message to start" : "Queue this message for after the turn (Enter)" }
      : { name: "Send", title: "Send (Enter)" }
  const model = info?.models.find((m) => m.id === info.modelId)
  const hint = useMemo(() => {
    // The banner says it when sending is shut.
    if (!account || account.expired || blocked) return null
    const view = limitsView(account)
    const window = !view.windows
      ? null
      : [
          { name: "5-hour limit", w: account.fiveHour },
          { name: "Weekly limit", w: account.weekly },
        ]
          .filter((x) => x.w && x.w.percent >= 80)
          .sort((a, b) => b.w!.percent - a.w!.percent)[0]
    const low = account.packs.find((p) => tokensLeft(p) > 0 && packLow(p))
    // A pack with tokens left pays when a window is full: the window's warning is not the news then, the pack running out is.
    if (hasPackLeft(account.packs)) return low && (window || !view.windows) ? `Code pack running low: ${leftLine(low)}` : null
    if (!window) return null
    const reset = until(window.w!.resetsAt)
    return `${window.name} ${Math.round(window.w!.percent)}%${reset ? `, resets ${reset}` : ""}`
  }, [account, blocked])

  return (
    <div className="composer">
      {unsent && (
        <div className="unsent" role="status">
          <Icon name="info" />
          <span className="unsent-text selectable" title={unsent}>A message didn't go: “{unsent.length > 60 ? `${unsent.slice(0, 60)}…` : unsent}”</span>
          <button
            className="link"
            onClick={() => {
              // What was typed since stays: the unsent message goes in front of it.
              const r = applyDraft(textRef.current, caretRef.current, "edit", unsent)
              setText(r.text)
              putCaret(r.caret)
              setUnsent(null)
              box.current?.focus()
            }}
          >
            Restore
          </button>
          <button className="link" onClick={() => setUnsent(null)}>Dismiss</button>
        </div>
      )}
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
            touched.current = true
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            setClosed(null)
          }}
          onSelect={(e) => {
            touched.current = true
            setCaret(e.currentTarget.selectionStart)
          }}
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
            <Menu up title="Model and effort" className="model" openSignal={pickModelSignal} trigger={<><span className="trunc">{model?.name ?? info.model ?? "Model"}{info.variant ? ` · ${info.variant[0]!.toUpperCase()}${info.variant.slice(1)}` : ""}</span><Icon name="chevron-down" /></>}>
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
            className={`send ${stops ? "stop" : ""}`}
            title={label.title}
            aria-label={label.name}
            disabled={stops ? chat.stopping : !text.trim() || waiting}
            onClick={() => (stops ? void interrupt() : submit())}
          >
            <Icon name={stops ? "debug-stop" : "arrow-up"} />
          </button>
        </div>
      </div>
    </div>
  )
}
