import { useState } from "react"
import { Icon } from "./Icon"
import { buildPlan, canRetry, redo, retry, useStore, type Chat } from "./store"
import { plural } from "./util"

const MARK = { added: "Added", modified: "Edited", deleted: "Deleted" } as const

/** A staged rewind: what it hid and put back, until the next message makes it final. */
export function Rewound({ revert }: { revert: NonNullable<Chat["revert"]> }) {
  const [open, setOpen] = useState(false)
  const n = revert.files.length
  return (
    <div className="rewound">
      <div className="rewound-head">
        <Icon name="discard" />
        <span className="rewound-text">
          Rewound {plural(revert.turns, "turn")}
          {n > 0 && ` · ${plural(n, "file")} put back`}
        </span>
        {n > 0 && (
          <button className="icon-button" title={open ? "Hide the files" : "Show the files"} aria-label={open ? "Hide the files" : "Show the files"} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? "chevron-up" : "chevron-down"} />
          </button>
        )}
        <button className="secondary" title="Bring the turns and their files back" onClick={() => void redo()}>
          <Icon name="redo" /> Redo
        </button>
      </div>
      {open && (
        <ul className="rewound-files">
          {revert.files.map((f) => (
            <li key={f.file}>
              <span className="muted small rewound-status">{MARK[f.status] ?? "Edited"}</span>
              <span className="mono trunc" title={f.file}>
                {f.file}
              </span>
              <span className="counts">
                {f.additions > 0 && <span className="add">+{f.additions}</span>}
                {f.deletions > 0 && <span className="del">−{f.deletions}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {revert.crossesApply && <div className="muted small">This goes back past changes already applied to the main folder.</div>}
      <div className="muted small">Your next message continues from here and makes this final.</div>
    </div>
  )
}

/** Under the end of the flow: why a turn stopped, Try again, Build this plan. */
export function Outcome({ chat }: { chat: Chat }) {
  const info = useStore((s) => s.info)
  const mode = useStore((s) => s.mode)
  const busy = chat.status.kind === "working" || chat.status.kind === "retrying" || chat.creating
  const last = chat.items[chat.items.length - 1]
  const stopped = chat.status.kind === "stopped" ? chat.status.reason : undefined
  // The core ends a stop with its own note in the transcript: the line is for when there is none.
  const said = last?.kind === "note"
  const retryable = !busy && !chat.revert && canRetry(chat)
  const planned = !busy && !chat.revert && chat.status.kind === "idle" && (info?.agent === "plan" || mode === "plan") && last?.kind === "text"
  return (
    <>
      {stopped && !said && (
        <div className="line muted">
          <Icon name="info" />
          <span>{stopped === "budget" ? "Stopped: this session reached its budget." : "Stopped: the model declined this prompt."}</span>
        </div>
      )}
      {retryable && (
        <div className="outcome">
          <button className="secondary" title="Send the last message again" onClick={() => void retry()}>
            <Icon name="refresh" /> Try again
          </button>
        </div>
      )}
      {planned && (
        <div className="outcome">
          <button className="primary" title="Switches to Edits and carries the plan out" onClick={() => void buildPlan()}>
            <Icon name="tools" /> Build this plan
          </button>
        </div>
      )}
    </>
  )
}
