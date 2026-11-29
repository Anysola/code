import { useState } from "react"
import type { FormField, PermissionRequest, QuestionRequest, FormRequest } from "../../../desktop/src/bridge"
import { openDiff, openUrl } from "./host"
import { Icon } from "./Icon"
import { formValue } from "./logic"
import { Diff } from "./Messages"
import { replyForm, replyPermission, replyQuestion } from "./store"

const TITLES: Record<string, string> = {
  shell: "Run this command?",
  read: "Read this file?",
  edit: "Edit this file?",
  write: "Write this file?",
  webfetch: "Fetch this page?",
  external_directory: "Work outside this folder?",
}

export function PermissionCard({ p }: { p: PermissionRequest }) {
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const shell = p.action === "shell"
  const files = p.files ?? []
  const answer = (reply: "once" | "always" | "reject") => {
    if (busy) return
    setBusy(true)
    void replyPermission(p, reply).finally(() => setBusy(false))
  }
  const compare = () => {
    setProblem(null)
    openDiff({
      requestId: p.requestId,
      sessionId: p.sessionId,
      rootId: p.rootId ?? null,
      directory: p.directory,
      files: files.map((f) => ({ file: f.file, patch: f.patch, status: f.status })),
    }).catch((e) => setProblem(typeof e === "string" ? e : "Couldn't open the comparison."))
  }
  return (
    <div
      className="card ask"
      role="group"
      aria-label={TITLES[p.action] ?? `Allow ${p.action}?`}
      tabIndex={0}
      // Enter and Esc answer only while the card itself has the focus: Enter in the message box never lands here.
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === "Enter") (e.preventDefault(), answer("once"))
        else if (e.key === "Escape") (e.preventDefault(), answer("reject"))
      }}
    >
      <div className="card-title">
        <Icon name="shield" /> {TITLES[p.action] ?? `Allow ${p.action}?`}
        {p.sessionId !== (p.rootId ?? p.sessionId) && <span className="muted small"> · asked by a subagent</span>}
      </div>
      {shell ? (
        <div className="mono pre cmd selectable scroll">
          {p.resources.map((r) => (
            <div key={r}>
              <span className="prompt">$ </span>
              {r}
            </div>
          ))}
        </div>
      ) : files.length > 0 ? (
        <div className="scroll">
          {files.map((f) => (
            <Diff key={f.file} file={f} compact />
          ))}
        </div>
      ) : (
        p.resources.some((r) => r !== "*") && <div className="mono small selectable break">{p.resources.filter((r) => r !== "*").join(", ")}</div>
      )}
      {problem && <div className="muted small">{problem}</div>}
      <div className="buttons">
        <button className="primary" disabled={busy} title="Enter" onClick={() => answer("once")}>
          Allow once
        </button>
        {p.canAlways && (
          <button className="secondary" disabled={busy} onClick={() => answer("always")}>
            Always allow
          </button>
        )}
        <button className="secondary" disabled={busy} title="Esc" onClick={() => answer("reject")}>
          Deny
        </button>
        {p.action === "edit" && files.length > 0 && files.length <= 4 && (
          <button className="secondary" onClick={compare}>
            <Icon name="diff" /> Open diff
          </button>
        )}
      </div>
    </div>
  )
}

export function QuestionCard({ q }: { q: QuestionRequest }) {
  const [picked, setPicked] = useState<string[][]>(() => q.questions.map(() => []))
  const [other, setOther] = useState<string[]>(() => q.questions.map(() => ""))
  const toggle = (i: number, label: string, multiple: boolean) =>
    setPicked((p) => p.map((l, k) => (k !== i ? l : multiple ? (l.includes(label) ? l.filter((x) => x !== label) : [...l, label]) : [label])))
  const answers = q.questions.map((_, i) => [...picked[i]!, ...(other[i]!.trim() ? [other[i]!.trim()] : [])])
  const ready = answers.every((a) => a.length > 0)
  return (
    <div className="card ask" role="group" aria-label="Question from Anysola Code">
      {q.questions.map((qq, i) => (
        <div className="question" key={i}>
          {qq.header && <div className="muted small">{qq.header}</div>}
          <div className="card-title">{qq.question}</div>
          {qq.options.map((o) => (
            <label className="option" key={o.label}>
              <input type={qq.multiple ? "checkbox" : "radio"} name={`q${i}`} checked={picked[i]!.includes(o.label)} onChange={() => toggle(i, o.label, !!qq.multiple)} />
              <span>
                {o.label}
                {o.description && <span className="muted small"> {o.description}</span>}
              </span>
            </label>
          ))}
          <input
            className="field"
            placeholder="Something else…"
            value={other[i]}
            onChange={(e) => setOther((l) => l.map((v, k) => (k === i ? e.target.value : v)))}
          />
        </div>
      ))}
      <div className="buttons">
        <button className="primary" disabled={!ready} onClick={() => void replyQuestion(q, answers)}>
          Answer
        </button>
        <button className="secondary" onClick={() => void replyQuestion(q, null)}>
          Skip
        </button>
      </div>
    </div>
  )
}

export function FormCard({ f }: { f: FormRequest }) {
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(f.fields.filter((x) => x.default !== undefined).map((x) => [x.key, x.default])))
  const set = (k: string, v: unknown) => setValues((s) => ({ ...s, [k]: v }))
  const ready = f.fields.every((x) => !x.required || x.type === "external" || (values[x.key] !== undefined && values[x.key] !== "" && !(Array.isArray(values[x.key]) && (values[x.key] as unknown[]).length === 0)) || x.type === "boolean")
  return (
    <div className="card ask" role="group" aria-label={f.title}>
      <div className="card-title">
        <Icon name="comment" /> {f.title || f.server}
      </div>
      {f.message && <div className="small selectable pre">{f.message}</div>}
      {f.fields.map((x) => (
        <FormInput key={x.key} x={x} value={values[x.key]} onChange={(v) => set(x.key, v)} />
      ))}
      <div className="buttons">
        <button
          className="primary"
          disabled={!ready}
          onClick={() => void replyForm(f, { action: "accept", values: Object.fromEntries(f.fields.filter((x) => x.type !== "external").map((x) => [x.key, formValue(x, values[x.key])]).filter(([, v]) => v !== undefined)) })}
        >
          Submit
        </button>
        <button className="secondary" onClick={() => void replyForm(f, { action: "decline" })}>
          Decline
        </button>
        <button className="secondary" onClick={() => void replyForm(f, { action: "cancel" })}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function FormInput({ x, value, onChange }: { x: FormField; value: unknown; onChange: (v: unknown) => void }) {
  const label = (
    <span>
      {x.title}
      {x.required && " *"}
      {x.description && <span className="muted small"> {x.description}</span>}
    </span>
  )
  if (x.type === "external")
    return (
      <button className="secondary" onClick={() => x.url && void openUrl(x.url).catch(() => undefined)}>
        <Icon name="link-external" /> {x.title || "Open"}
      </button>
    )
  if (x.type === "boolean")
    return (
      <label className="option">
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    )
  if (x.type === "multiselect")
    return (
      <div className="question">
        {label}
        {(x.options ?? []).map((o) => (
          <label className="option" key={o.value}>
            <input
              type="checkbox"
              checked={Array.isArray(value) && value.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...(Array.isArray(value) ? value : []), o.value] : (Array.isArray(value) ? value : []).filter((v) => v !== o.value))}
            />
            {o.label}
          </label>
        ))}
      </div>
    )
  const numeric = x.type === "number" || x.type === "integer"
  return (
    <label className="question">
      {label}
      {x.options && !x.custom ? (
        <select className="field" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          <option value="" />
          {x.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          className="field"
          type={numeric ? "number" : "text"}
          min={x.minimum}
          max={x.maximum}
          value={String(value ?? "")}
          onChange={(e) => onChange(numeric ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)}
        />
      )}
    </label>
  )
}
