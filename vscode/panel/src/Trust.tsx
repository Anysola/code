// What a project's own files want to run, in the chat of its folder. Nothing of it applies until the user answers here;
// the card never answers by itself and has no key bound to Allow. Everything the project wrote is plain text.
import { useState } from "react"

import type { TrustItem, TrustKind } from "../../../desktop/src/bridge"
import { Icon } from "./Icon"
import { answerTrust, useStore } from "./store"

const KIND_ORDER: TrustKind[] = ["hooks", "mcp", "formatter", "permissions", "remote", "lsp"]
const HEADING: Record<TrustKind, string> = {
  hooks: "Hooks",
  mcp: "MCP servers",
  formatter: "Formatters",
  permissions: "Changes to your rules",
  remote: "What it downloads",
  lsp: "Language servers",
}
const DOES = { run: "run commands", rules: "change your rules", fetch: "download files", lsp: "run language servers" } as const
const doesOf = (kind: TrustKind): keyof typeof DOES => (kind === "permissions" ? "rules" : kind === "remote" ? "fetch" : kind === "lsp" ? "lsp" : "run")

/** "Let this project run commands, change your rules and download files?" for what waits. */
function question(items: TrustItem[]) {
  const does = (["run", "rules", "fetch", "lsp"] as const).filter((d) => items.some((i) => doesOf(i.kind) === d)).map((d) => DOES[d])
  const list = does.length > 1 ? `${does.slice(0, -1).join(", ")} and ${does[does.length - 1]}` : does[0]
  return `Let this project ${list}?`
}

function consequence(items: TrustItem[]) {
  const does = new Set(items.map((i) => doesOf(i.kind)))
  if (does.size > 1) return "None of this applies until you allow it. Allow only if you trust this project."
  if (does.has("rules")) return "These change what the agent may do without asking you. Allow only if you trust this project."
  if (does.has("fetch")) return "Downloaded when you open this project and when its config changes. Allow only if you trust this project."
  if (does.has("lsp")) return "Language servers run this project's own config, plugins and build tooling on edited files. Allow only if you trust this project."
  return "Its config starts these on this computer once you allow them. Allow only if you trust this project."
}

/** The waiting items of each project file, in the order the agent lists them. */
export function waitingFiles(items: TrustItem[]): [string, TrustItem[]][] {
  const files = new Map<string, TrustItem[]>()
  for (const i of items) if (i.decision === null) files.set(i.path, [...(files.get(i.path) ?? []), i])
  return [...files.entries()]
}

export function TrustCards() {
  const trust = useStore((s) => s.trust)
  const files = waitingFiles(trust)
  if (files.length === 0) return null
  return (
    <div className="trustbox">
      {files.map(([path, items]) => (
        <TrustCard key={`${path}:${items.map((i) => i.digest).join(",")}`} path={path} items={items} />
      ))}
    </div>
  )
}

function TrustCard({ path, items }: { path: string; items: TrustItem[] }) {
  const folder = useStore((s) => s.folder)
  const [busy, setBusy] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const answer = (allow: boolean) => {
    setBusy(allow)
    setError(null)
    void answerTrust(items, allow).then((e) => {
      setError(e)
      setBusy(null)
    })
  }
  const sorted = [...items].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
  const hooks = items.find((i) => i.kind === "hooks")
  const onlyHooks = items.length === 1 && !!hooks
  const removed = !!hooks && hooks.entries.length === 0
  const changed = !!hooks?.standing && !removed
  const reasked = !!hooks?.reasked && !removed && !changed
  const shown = folder && path.replace(/\\/g, "/").startsWith(folder.replace(/\\/g, "/").replace(/\/$/, "") + "/") ? path.slice(folder.length + 1) : path
  return (
    <section className="card trust" aria-label="What this project wants to change">
      <div className="card-title">
        <Icon name="shield" />
        {onlyHooks && removed ? "This project's hooks were removed" : onlyHooks && changed ? "This project's hooks changed" : onlyHooks && reasked ? "Allow this project's hooks again?" : question(items)}
      </div>
      <div className="muted small">
        {onlyHooks && removed
          ? "The file below no longer defines hooks. The ones you allowed before keep running until you stop them."
          : onlyHooks && changed
            ? `The ones you allowed before keep running until you allow ${hooks.entries.length === 1 ? "this one" : "these"}. Allow only if you trust the change.`
            : onlyHooks && reasked
              ? "You allowed this project's hooks before; it now uses moments that came later. Nothing of it runs until you allow it again."
              : consequence(items)}
      </div>
      <div className="trust-file mono small break" title={path}>{shown}</div>
      {sorted.map((item) =>
        onlyHooks && removed ? null : (
          <div key={item.kind} className="trust-kind">
            {(items.length > 1 || item.kind !== "hooks") && <div className="trust-heading">{HEADING[item.kind]}</div>}
            {item.entries.map((e, i) => (
              <div key={i} className="trust-entry">
                {e.label && <div className="muted small">{e.label}</div>}
                <div className="mono pre cmd selectable scroll">{e.command}</div>
                {e.detail && <div className="muted small selectable pre">{e.detail}</div>}
              </div>
            ))}
          </div>
        )
      )}
      <div className="buttons">
        <button className="primary" disabled={busy !== null} onClick={() => answer(true)}>{onlyHooks && removed ? "Stop running them" : "Allow"}</button>
        <button className="secondary" disabled={busy !== null} onClick={() => answer(false)}>{onlyHooks && removed ? "Keep them running" : "Don't allow"}</button>
        {busy !== null && <Icon name="loading" spin />}
      </div>
      {error && <div className="line problem"><Icon name="warning" /><span className="selectable">{error}</span></div>}
    </section>
  )
}
