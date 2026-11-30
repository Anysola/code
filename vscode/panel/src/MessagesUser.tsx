import { useEffect, useRef, useState } from "react"
import type { Item } from "../../../desktop/src/bridge"
import { Icon } from "./Icon"
import { Lru } from "./logic"
import { messageImages, OWN_COMMAND, OWN_COMMAND_SAID, resendMessage, rewind } from "./store"
import { openFile, plural } from "./util"
import { basename } from "./util"

type UserItem = Extract<Item, { kind: "user" }>

/** A copy button that says "Copied" for a moment. */
export function CopyButton({ text, label, className = "" }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return (
    <button
      className={`icon-button ${className}`}
      title={done ? "Copied" : label}
      aria-label={done ? "Copied" : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => setDone(false), 1500)
        })
      }}
    >
      <Icon name={done ? "check" : "copy"} />
    </button>
  )
}

// ---------------------------------------------------------------------------
// Sent images: read when the row scrolls into view, kept per message
// ---------------------------------------------------------------------------

/** The 30 messages looked at last; older ones are read again when they scroll back. */
const cache = new Lru<string[]>(30)

function Thumbnails({ id, count, sessionId }: { id: string; count: number; sessionId: string | null }) {
  const key = `${sessionId}:${id}`
  const [urls, setUrls] = useState<string[] | null>(cache.get(key) ?? null)
  const [big, setBig] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = box.current
    if (urls || !el || !sessionId) return
    let live = true
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      seen.disconnect()
      void messageImages(id).then((list) => {
        if (list.length) cache.set(key, list)
        if (live) setUrls(list)
      })
    })
    seen.observe(el)
    return () => {
      live = false
      seen.disconnect()
    }
  }, [id, key, sessionId, urls])
  const close = () => {
    setBig(null)
    opener.current?.focus()
  }
  return (
    <div className="thumbs" ref={box}>
      {urls && urls.length > 0 ? (
        urls.map((u, i) => (
          <button
            key={i}
            className="thumb"
            aria-label={`Image ${i + 1} of ${urls.length}`}
            title="Open image"
            onClick={(e) => {
              opener.current = e.currentTarget
              setBig(i)
            }}
          >
            <img src={u} alt="" />
          </button>
        ))
      ) : urls ? (
        <span className="muted small">
          <Icon name="file-media" /> {plural(count, "image")} couldn't be read
        </span>
      ) : (
        Array.from({ length: count }, (_, i) => <span className="thumb blank" key={i} />)
      )}
      {urls && big !== null && urls[big] && <Lightbox urls={urls} at={big} onMove={setBig} onClose={close} />}
    </div>
  )
}

/** An image large over the panel. Escape closes it (and only that: the message box's Escape would stop the turn). */
function Lightbox({ urls, at, onMove, onClose }: { urls: string[]; at: number; onMove: (i: number) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.focus(), [])
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation()
      onClose()
    } else if (e.key === "ArrowRight" && at < urls.length - 1) onMove(at + 1)
    else if (e.key === "ArrowLeft" && at > 0) onMove(at - 1)
  }
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Image" tabIndex={-1} ref={box} onKeyDown={key} onClick={onClose}>
      <img src={urls[at]} alt="" onClick={(e) => e.stopPropagation()} />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        {urls.length > 1 && (
          <button className="icon-button" title="Previous image" aria-label="Previous image" disabled={at === 0} onClick={() => onMove(at - 1)}>
            <Icon name="chevron-left" />
          </button>
        )}
        {urls.length > 1 && <span className="small">{at + 1} / {urls.length}</span>}
        {urls.length > 1 && (
          <button className="icon-button" title="Next image" aria-label="Next image" disabled={at === urls.length - 1} onClick={() => onMove(at + 1)}>
            <Icon name="chevron-right" />
          </button>
        )}
        <button className="icon-button" title="Close" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// A message the user sent
// ---------------------------------------------------------------------------

export function UserMessage({ item, directory, sessionId, running }: { item: UserItem; directory: string; sessionId: string | null; running: boolean }) {
  // The editor context the panel attached ("@file (lines a-b)" and a blank line) shows as a chip, not as text.
  const ctx = /^@(\S+)(?: \(lines (\d+)(?:-(\d+))?\))?\n\n([\s\S]*)$/.exec(item.text)
  const text = ctx ? ctx[4]! : item.text
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const canResend = !item.command && !item.declined && !running && !!sessionId
  const canRewind = !running && !!sessionId

  useEffect(() => {
    const el = area.current
    if (!editing || !el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])
  const fit = (el: HTMLTextAreaElement) => {
    el.style.height = "auto"
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`
  }
  useEffect(() => {
    if (editing && area.current) fit(area.current)
  }, [editing])
  const stop = () => {
    setEditing(false)
    setProblem(null)
    // Back on the pencil, so the keyboard does not lose its place.
    requestAnimationFrame(() => editButton.current?.focus())
  }
  const submit = () => {
    // The draft stands for the visible text; the editor chip ("@file ...") stays with the message.
    const body = draft.trim()
    if (!body) return
    if (OWN_COMMAND.test(body)) return setProblem(OWN_COMMAND_SAID)
    setEditing(false)
    setProblem(null)
    void resendMessage(item.id, ctx ? `${item.text.slice(0, item.text.length - ctx[4]!.length)}${body}` : body)
  }

  if (editing)
    return (
      <div className="msg user editing">
        <textarea
          ref={area}
          className="edit-area"
          aria-label="Edit message"
          rows={2}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setProblem(null)
            fit(e.currentTarget)
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            } else if (e.key === "Escape") {
              e.stopPropagation()
              stop()
            }
          }}
        />
        {problem && <div className="line problem small">{problem}</div>}
        <div className="edit-bar">
          <span className="muted small">Sends again from here, in place of this message and the turns after it</span>
          <button className="secondary" onClick={stop}>Cancel</button>
          <button className="primary" disabled={!draft.trim()} onClick={submit}>Send</button>
        </div>
      </div>
    )

  return (
    <div className="msg user" data-message={item.id}>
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
        {item.command ? <span className="mono">{item.command}</span> : text}
        {item.images > 0 && <Thumbnails id={item.id} count={item.images} sessionId={sessionId} />}
      </div>
      {item.declined && <div className="muted small tag">Declined, not sent with the conversation</div>}
      <div className="msg-actions" role="toolbar" aria-label="Message actions">
        <CopyButton text={text} label="Copy message" />
        {canResend && (
          <button
            ref={editButton}
            className="icon-button"
            title="Edit and send again"
            aria-label="Edit and send again"
            onClick={() => {
              setDraft(text)
              setEditing(true)
            }}
          >
            <Icon name="edit" />
          </button>
        )}
        {canRewind && (
          <button
            className="icon-button"
            title="Rewind to before this message: puts the files back and returns the text to the message box"
            aria-label="Rewind to before this message"
            onClick={() => void rewind(item.id)}
          >
            <Icon name="discard" />
          </button>
        )}
      </div>
    </div>
  )
}
