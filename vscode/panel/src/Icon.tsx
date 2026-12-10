import { useEffect, useRef, useState, type ReactNode } from "react"

export const Icon = ({ name, spin = false, className = "" }: { name: string; spin?: boolean; className?: string }) => (
  <i className={`codicon codicon-${name}${spin ? " codicon-modifier-spin" : ""} ${className}`} aria-hidden />
)

/** A button that opens a small list: down from the top bar, up from the composer. */
export function Menu({
  trigger,
  title,
  up = false,
  align = "left",
  className = "",
  wide = false,
  openSignal = 0,
  children,
}: {
  trigger: ReactNode
  title: string
  up?: boolean
  align?: "left" | "right"
  className?: string
  wide?: boolean
  /** Counts up to open the list from outside ("Choose another model"). */
  openSignal?: number
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  useEffect(() => {
    if (openSignal > 0) setOpen(true)
  }, [openSignal])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", away)
    return () => document.removeEventListener("mousedown", away)
  }, [open])
  // The first row takes focus, so the arrows work at once.
  useEffect(() => {
    if (open) box.current?.querySelector<HTMLElement>(".menu-list [role=menuitem]")?.focus()
  }, [open])
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation()
      setOpen(false)
      box.current?.querySelector<HTMLElement>(".menu-trigger")?.focus()
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && open) {
      e.preventDefault()
      const items = [...(box.current?.querySelectorAll<HTMLElement>(".menu-list [role=menuitem]") ?? [])]
      const at = items.indexOf(document.activeElement as HTMLElement)
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
    }
  }
  return (
    <div className={`menu ${className}`} ref={box} onKeyDown={key}>
      <button className="menu-trigger" title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div className={`menu-list ${up ? "up" : "down"} ${align} ${wide ? "wide" : ""}`} role="menu">
          {children(close)}
        </div>
      )}
    </div>
  )
}

export function MenuItem({
  icon,
  check,
  hint,
  sub,
  right,
  onClick,
  children,
}: {
  icon?: string
  check?: boolean
  hint?: string
  /** A second line under the label that wraps instead of being cut (the mode menu's descriptions). */
  sub?: ReactNode
  right?: ReactNode
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button className="menu-item" role="menuitem" title={hint} onClick={onClick}>
      <span className="menu-mark">{check ? <Icon name="check" /> : icon ? <Icon name={icon} /> : null}</span>
      {sub ? (
        <span className="menu-text two">
          <span>{children}</span>
          <span className="menu-sub">{sub}</span>
        </span>
      ) : (
        <span className="menu-text">{children}</span>
      )}
      {right && <span className="menu-right">{right}</span>}
    </button>
  )
}

export const Sep = () => <div className="menu-sep" role="separator" />

/** The Anysola A. */
export const Mark = ({ className = "" }: { className?: string }) => (
  <svg viewBox="0 0 365.18 280.9" className={className} fill="currentColor" aria-hidden>
    <path d="M145.43 0 L208.55 0 L222.7 22.31 L73.74 280.9 L17.31 280.9 L0 250.08 Z" />
    <path d="M235.09 40.45 L365.18 249.81 L347.6 280.9 L288.09 280.9 L189.33 119.48 Z" />
  </svg>
)
