import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { hasPackLeft, leftLine, limitsView, packLow, tokensLeft } from "../../../desktop/src/tokens"
import type { Attachment, MemoryFiles, MemoryScope } from "../../../desktop/src/bridge"
import { useBlocked } from "./Banner"
import { AsideCard, ContextMeter, MemoryChoice, Tasks, Thumbs } from "./ComposerCards"
import "./composer.css"
import { droppedUris, invoke, pickImages } from "./host"
import { Icon, Menu, MenuItem, Sep } from "./Icon"
import {
  addImages,
  IMAGE_COUNT,
  IMAGE_MAX,
  IMAGE_TYPES,
  addMemory,
  askAside,
  closeAside,
  canRetry,
  compact,
  addEditor,
  dismissEditor,
  editorKey,
  interrupt,
  memoryFiles,
  chooseBuild,
  pickMode,
  pickModel,
  send,
  rememberText,
  restoredText,
  redo,
  retry,
  setUnsent,
  showAccount,
  startNewSession,
  takeFocus,
  takeOps,
  undo,
  useStore,
  type DraftOp,
  type PickedMode,
} from "./store"
import { mentionAt, mentionOf, applyDraft, base64Of, fileRefusal, ownCommand, ownWithImages, RECALLED, recallStep, untypedAfter, untypedSlash, uriList, type OwnName } from "./logic"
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

/** The panel's own commands. A folder command with the same name is not offered: these win (as in the desktop app). */
const OWN_ROWS: Record<OwnName | "btw" | "memory", { icon: string; detail: string }> = {
  undo: { icon: "discard", detail: "Rewind the last turn and put its message back here" },
  redo: { icon: "redo", detail: "Put back what the rewind undid" },
  retry: { icon: "refresh", detail: "Send the last message again" },
  compact: { icon: "fold", detail: "Summarize the conversation to free up context" },
  btw: { icon: "comment-discussion", detail: "Ask a side question; the answer isn't kept in the conversation" },
  memory: { icon: "book", detail: "Add a line to AGENTS.md" },
  new: { icon: "add", detail: "Start a new session in this folder" },
  plan: { icon: "checklist", detail: "Plan before changing anything" },
  build: { icon: "tools", detail: "Make changes (the default agent)" },
}
const OWN_SET = new Set(Object.keys(OWN_ROWS))

const readImage = (f: File) =>
  new Promise<Attachment | null>((done) => {
    const r = new FileReader()
    r.onload = () => done({ mime: f.type, data: base64Of(String(r.result)), name: f.name || "image" })
    r.onerror = () => done(null)
    r.readAsDataURL(f)
  })

const DRAG_TYPES = ["Files", "application/vnd.code.uri-list", "text/uri-list"]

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
  const images = useStore((s) => s.images)
  const aside = useStore((s) => s.aside)
  // A hidden page is not kept alive: what was being typed comes back with the page.
  const [text, setTextNow] = useState(restoredText)
  // The box is the one writer of its text: `textRef` is always what is in it now, whatever a render saw.
  const textRef = useRef(text)
  const setText = (t: string) => {
    textRef.current = t
    setTextNow(t)
    rememberText(t)
  }
  // Whether the text in the box was typed here: a recalled or restored line is not, until it is edited.
  const untypedRef = useRef(false)
  const [untyped, setUntypedState] = useState(false)
  const setUntyped = (u: boolean) => {
    untypedRef.current = u
    setUntypedState(u)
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
  /** How far back ArrowUp went through the messages sent; null when not recalling. */
  const [recall, setRecall] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  /** `/memory <note>` waiting for where it goes: `line` is the box text it came from. */
  const [memoryAsk, setMemoryAsk] = useState<{ line: string; note: string } | null>(null)
  const [memoryPaths, setMemoryPaths] = useState<MemoryFiles | null>(null)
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
      setUntyped(untypedAfter(untypedRef.current, op.kind, true))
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

  // What was sent before in this session, newest first (ArrowUp walks back through it).
  const history = useMemo(
    () => chat.items.filter((i): i is Extract<typeof i, { kind: "user" }> => i.kind === "user" && !i.command && !!i.text.trim()).map((i) => i.text).reverse(),
    [chat.items],
  )
  // A recalled message is not typed: it never opens the `/` or `@` menu by itself.
  const recalled = recall !== null && text === history[recall]
  const at = recalled ? null : mentionAt(text, caret)
  // Text not typed here never opens the `/` menu by itself.
  const typed = at?.kind === "/" && untyped ? null : at
  useEffect(() => {
    if (typed?.kind !== "@" || Date.now() - loaded.current < 30_000) return
    loaded.current = Date.now()
    void invoke<string[]>("project_files", { directory: chat.directory }).then(setPaths, () => setPaths([]))
  }, [typed?.kind, typed?.start, chat.directory])
  const own = useMemo<Row[]>(() => {
    const has = chat.sessionId !== null
    const names: (OwnName | "btw" | "memory")[] = [
      ...(has ? (["undo"] as const) : []),
      ...(chat.revert ? (["redo"] as const) : []),
      ...(canRetry(chat) ? (["retry"] as const) : []),
      ...(has ? (["compact"] as const) : []),
      "new",
      "plan",
      "build",
      ...(has ? (["btw"] as const) : []),
      "memory",
    ]
    return names.map((n) => ({
      key: `a:${n}`,
      icon: OWN_ROWS[n].icon,
      name: n,
      detail: OWN_ROWS[n].detail,
      ...(n === "btw" || n === "memory" ? { insert: `/${n} ` } : { run: () => runOwn(n) }),
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat])
  const rows = useMemo<Row[]>(() => {
    if (!typed) return []
    if (typed.kind === "@")
      return rank(paths, typed.query).map((p) => ({ key: p, icon: p.endsWith("/") ? "folder" : "file", name: basename(p.replace(/\/$/, "")) + (p.endsWith("/") ? "/" : ""), detail: dirname(p.replace(/\/$/, "")), insert: p.endsWith("/") ? mentionOf(p).replace(/"$/, "") : `${mentionOf(p)} ` }))
    const all: Row[] = [
      ...own,
      ...(palette?.commands ?? []).filter((c) => !OWN_SET.has(c.name)).map((c) => ({ key: `c:${c.name}`, icon: "terminal", name: c.name, detail: c.description ?? "", insert: `/${c.name} ` })),
      ...(palette?.skills ?? []).map((k) => ({ key: `s:${k.name}`, icon: "sparkle", name: k.name, detail: k.description ?? "", insert: `@${k.name} ` })),
    ]
    const q = typed.query.toLowerCase()
    return all.filter((r) => r.name.toLowerCase().includes(q)).sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))).slice(0, 8)
  }, [typed?.kind, typed?.query, paths, palette, own])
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
    setUntyped(false)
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
    setUntyped(false)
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
  const canSend = !!text.trim() || images.length > 0

  /** Runs one of the panel's own commands that takes no text; true when it ran. */
  function runOwn(name: OwnName): boolean {
    if (name === "new") void startNewSession()
    else if (name === "plan") void pickMode("plan")
    else if (name === "build") void chooseBuild()
    else if (chat.sessionId === null) {
      setProblem(`/${name} works on a conversation: send a message first.`)
      return false
    } else if (name === "undo") void undo()
    else if (name === "compact") void compact()
    else if (name === "redo") {
      if (!chat.revert) {
        setProblem("Nothing to redo.")
        return false
      }
      void redo()
    } else if (name === "retry") {
      if (!canRetry(chat)) {
        setProblem("Sending again won't help with this one.")
        return false
      }
      void retry()
    }
    setProblem(null)
    return true
  }

  /** Reads image files (a paste, a drop) into the draft. A file is read only after its type and size are checked: a 1 GB drop is never read. */
  const addFiles = async (files: File[]) => {
    const refused: string[] = []
    const take: File[] = []
    const room = Math.max(0, IMAGE_COUNT - images.length)
    for (const f of files) {
      const why = fileRefusal(f, IMAGE_TYPES, IMAGE_MAX)
      if (why) refused.push(why)
      else if (take.length >= room) refused.push(`At most ${IMAGE_COUNT} images go with one message.`)
      else take.push(f)
    }
    const read = await Promise.all(take.map(readImage))
    const ok = read.filter((a): a is Attachment => a !== null)
    if (ok.length < read.length) refused.push("A file couldn't be read.")
    if (refused.length) setProblem([...new Set(refused)].join(" "))
    if (ok.length) addImages(ok)
  }

  const submit = () => {
    if (!canSend || waiting) return
    if (untypedSlash(untypedRef.current, text)) return setProblem(RECALLED)
    // An own command takes no images: the text stays, nothing goes on to `send`.
    const withImages = images.length > 0 ? ownWithImages(text) : null
    if (withImages) return setProblem(withImages)
    const cmd = ownCommand(text)
    if (cmd) {
      if (cmd.name === "btw") {
        if (!cmd.arg) return setProblem("Type your question after /btw.")
        if (chat.sessionId === null) return setProblem("Side questions are about a conversation: send a message first.")
        void askAside(cmd.arg)
        setText("")
        return setProblem(null)
      }
      if (cmd.name === "memory") {
        if (!cmd.arg) return setProblem("Type the note after /memory.")
        setProblem(null)
        setMemoryPaths(null)
        setMemoryAsk({ line: text, note: cmd.arg })
        void memoryFiles().then(setMemoryPaths)
        return
      }
      if (runOwn(cmd.name)) setText("")
      return
    }
    setProblem(null)
    setRecall(null)
    // Clear first, then send: `send` puts the text back (a `restore` op) when it did not take the message, and that must land on the emptied box.
    setText("")
    setUntyped(false)
    void send(text, attach)
  }

  const chooseMemory = (scope: MemoryScope) => {
    const ask = memoryAsk
    if (!ask) return
    void addMemory(scope, ask.note).then((ok) => {
      if (!ok) return
      setMemoryAsk(null)
      // The line goes only if it is still what was typed.
      if (textRef.current.trim() === ask.line.trim()) setText("")
      box.current?.focus()
    })
  }
  const cancelMemory = () => {
    setMemoryAsk(null)
    box.current?.focus()
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const files = [...e.dataTransfer.files]
    if (files.length) return void addFiles(files)
    // VS Code's Explorer and editor tabs (with Shift held) arrive as a uri-list.
    const uris = uriList(e.dataTransfer.getData("application/vnd.code.uri-list") || e.dataTransfer.getData("text/uri-list"))
    if (uris.length === 0) return
    droppedUris(uris).then(
      (mention) => (mention ? apply({ id: 0, kind: "mention", text: mention }) : setProblem("That can't be mentioned.")),
      () => setProblem("That couldn't be mentioned."),
    )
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
    if (e.key === "Escape" && aside) {
      e.preventDefault()
      closeAside()
      return
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const r = recallStep(e.key === "ArrowUp" ? "up" : "down", textRef.current, e.currentTarget.selectionStart, history, recall)
      if (r) {
        e.preventDefault()
        setRecall(r.at)
        apply({ id: 0, kind: "recall", text: r.text })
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
  const stops = running && !canSend
  const label = stops
    ? { name: "Stop", title: chat.stopping ? "Stopping…" : "Stop (Esc)" }
    : running
      ? { name: "Queue message", title: waiting ? "Waiting for the first message to start" : "Queue this message for after the turn (Enter)" }
      : { name: "Send", title: "Send (Enter)" }
  const model = info?.models.find((m) => m.id === info.modelId)
  const blind = images.length > 0 && model?.images === false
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
    // A pack with tokens (or credits) left pays when a window is full: the window's warning is not the news then, the pack running out is.
    if (hasPackLeft(account.packs)) return low && (window || !view.windows) ? `Code pack running low: ${leftLine(low)}` : null
    if (!window) return null
    const reset = until(window.w!.resetsAt)
    return `${window.name} ${Math.round(window.w!.percent)}%${reset ? `, resets ${reset}` : ""}`
  }, [account, blocked])

  return (
    <div
      className="composer"
      onDragOver={(e) => {
        if (DRAG_TYPES.some((t) => e.dataTransfer.types.includes(t))) {
          e.preventDefault()
          setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={onDrop}
    >
      {unsent && (
        <div className="unsent" role="status">
          <Icon name="info" />
          <span className="unsent-text selectable" title={unsent}>A message didn't go: “{unsent.length > 60 ? `${unsent.slice(0, 60)}…` : unsent}”</span>
          <button
            className="link"
            onClick={() => {
              // What was typed since stays: the unsent message goes in front of it.
              const r = applyDraft(textRef.current, caretRef.current, "edit", unsent)
              setUntyped(untypedAfter(untypedRef.current, "edit", true))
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
      {aside && <AsideCard aside={aside} directory={chat.directory} focusBox={() => box.current?.focus()} />}
      <Tasks todos={chat.todos} />
      {memoryAsk && <MemoryChoice files={memoryPaths} note={memoryAsk.note} onPick={chooseMemory} onCancel={cancelMemory} />}
      {problem && (
        <div className="compose-problem" role="status">
          {problem}
        </div>
      )}
      <div className={`compose-box ${dragging ? "dragging" : ""}`}>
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
        <Thumbs images={images} />
        {blind && (
          <div className="compose-warn" role="status">
            <Icon name="warning" /> {model?.name} doesn’t read images.
          </div>
        )}
        {dragging && <div className="drop-hint">Drop to attach an image, or hold Shift to mention a file</div>}
        <textarea
          ref={box}
          rows={2}
          value={text}
          placeholder="Ask Anysola Code…"
          aria-label="Message"
          onChange={(e) => {
            touched.current = true
            setUntyped(untypedAfter(untypedRef.current, "typed", true))
            setText(e.target.value)
            setCaret(e.target.selectionStart)
            setClosed(null)
            setRecall(null)
            setProblem(null)
            if (memoryAsk) setMemoryAsk(null)
          }}
          onPaste={(e) => {
            // Some apps put a picture next to their text: the text is what was meant.
            if (e.clipboardData.getData("text/plain").trim()) return
            let files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"))
            if (files.length === 0)
              files = [...e.clipboardData.items].filter((i) => i.kind === "file" && i.type.startsWith("image/")).flatMap((i) => i.getAsFile() ?? [])
            if (files.length === 0) return
            e.preventDefault()
            void addFiles(files)
          }}
          onSelect={(e) => {
            touched.current = true
            setCaret(e.currentTarget.selectionStart)
          }}
          onKeyDown={onKey}
        />
        <div className="compose-row">
          <Menu up title="Attach" className="plus" trigger={<Icon name="add" />}>
            {(close) => (
              <>
                <MenuItem icon="file-media" onClick={() => (close(), void pickImages().then(addImages, () => setProblem("The image couldn't be read.")))}>
                  Attach image…
                </MenuItem>
                <MenuItem icon="mention" hint="Type @ to search the folder" onClick={() => (close(), trigger("@"))}>
                  Mention a file
                </MenuItem>
              </>
            )}
          </Menu>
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
          <ContextMeter context={chat.context} busy={running} />
          <button
            className={`send ${stops ? "stop" : ""}`}
            title={label.title}
            aria-label={label.name}
            disabled={stops ? chat.stopping : !canSend || waiting}
            onClick={() => (stops ? void interrupt() : submit())}
          >
            <Icon name={stops ? "debug-stop" : "arrow-up"} />
          </button>
        </div>
      </div>
    </div>
  )
}
