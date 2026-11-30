import { useState } from "react"
import type { Queued } from "../../../desktop/src/bridge"
import { Icon } from "./Icon"
import { cancelQueued, queueSend, queueSteer, removeQueued, stopBackground, type Chat } from "./store"
import { plural } from "./util"

/** What waits in the session's inbox: while a turn runs it goes at the next step or after the turn; once the turn is over
 * it was not sent, and Send runs it. */
export function QueueRows({ queued, busy }: { queued: Queued[]; busy: boolean }) {
  if (queued.length === 0) return null
  return (
    <div className="queue">
      {!busy && (
        <div className="queue-head">
          <span>{queued.length === 1 ? "This message wasn't sent: the turn ended first." : `These ${queued.length} messages weren't sent: the turn ended first.`}</span>
          <button className="primary" onClick={() => void queueSend()}>
            {queued.length === 1 ? "Send" : "Send all"}
          </button>
        </div>
      )}
      {queued.map((q) => (
        <QueueRow key={q.id} q={q} busy={busy} />
      ))}
    </div>
  )
}

function QueueRow({ q, busy }: { q: Queued; busy: boolean }) {
  const [working, setWorking] = useState(false)
  const act = (run: () => Promise<void>) => () => {
    setWorking(true)
    void run().finally(() => setWorking(false))
  }
  const steering = busy && q.delivery === "steer"
  return (
    <div className="queue-row">
      <span className="queue-state">{steering ? "Next step" : busy ? "Queued" : "Not sent"}</span>
      <span className="queue-text trunc" title={q.text}>
        {q.text || (q.images ? "" : "(empty)")}
      </span>
      {q.images > 0 && (
        <span className="muted small queue-images" title={plural(q.images, "image")}>
          <Icon name="file-media" /> {q.images}
        </span>
      )}
      {steering ? (
        <Icon name="loading" spin />
      ) : (
        <span className="queue-buttons">
          {busy && !q.id.startsWith("held:") && (
            <button className="link" title="Hand it to the running turn at its next step" disabled={working} onClick={act(() => queueSteer(q))}>
              Send now
            </button>
          )}
          <button className="icon-button" title="Edit: the text goes back to the message box" aria-label="Edit" disabled={working} onClick={act(() => cancelQueued(q))}>
            <Icon name="edit" />
          </button>
          <button className="icon-button" title="Remove" aria-label="Remove" disabled={working} onClick={act(() => removeQueued(q))}>
            <Icon name="close" />
          </button>
        </span>
      )}
    </div>
  )
}

/** Commands the agent left running in the background: one line, opened to the list with a Stop for each. */
export function BackgroundRow({ list }: { list: Chat["background"] }) {
  const [open, setOpen] = useState(false)
  const [stopping, setStopping] = useState<string | null>(null)
  if (list.length === 0) return null
  return (
    <div className="background">
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} className="chev" />
        <Icon name="terminal" />
        <span className="verb">{list.length === 1 ? "1 background command" : `${list.length} background commands`}</span>
      </button>
      {open &&
        list.map((b) => (
          <div className="background-row" key={b.id}>
            <span className="mono trunc" title={b.command}>
              {b.command}
            </span>
            <button
              className="icon-button"
              title="Stop this command"
              aria-label={`Stop ${b.command}`}
              disabled={stopping === b.id}
              onClick={() => {
                setStopping(b.id)
                void stopBackground(b.id).finally(() => setStopping(null))
              }}
            >
              <Icon name={stopping === b.id ? "loading" : "debug-stop"} spin={stopping === b.id} />
            </button>
          </div>
        ))}
    </div>
  )
}
