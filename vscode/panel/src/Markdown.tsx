import { isValidElement, memo, useState, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { Icon } from "./Icon"
import { openFile, openLink } from "./util"

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ""
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="icon-button"
      title={done ? "Copied" : label}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        })
      }}
    >
      <Icon name={done ? "check" : "copy"} />
    </button>
  )
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const code = textOf(children).replace(/\n$/, "")
  const lang = /language-([\w-]+)/.exec(((children as { props?: { className?: string } } | undefined)?.props?.className) ?? "")?.[1]
  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span>{lang ?? ""}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre>{children}</pre>
    </div>
  )
}

const FILE = /^[\w@~./\\-]+\.[A-Za-z0-9]{1,8}(?::\d+(?:-\d+)?)?$/

/** An assistant reply. Raw HTML is not rendered; images are links (the page loads nothing from outside). */
export const Markdown = memo(function Markdown({ text, directory }: { text: string; directory: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          code: ({ className, children }) => {
            const t = textOf(children)
            if (!className && FILE.test(t) && /[/.]/.test(t)) {
              const m = /^(.*?)(?::(\d+))?(?:-\d+)?$/.exec(t)!
              return (
                <button className="file-link" onClick={() => openFile(directory, m[1]!, Number(m[2] ?? 1))}>
                  <code>{t}</code>
                </button>
              )
            }
            return <code className={className}>{children}</code>
          },
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault()
                if (href) openLink(directory, href)
              }}
            >
              {children}
            </a>
          ),
          img: ({ alt, src }) => (
            <a
              href={src}
              onClick={(e) => {
                e.preventDefault()
                if (src) openLink(directory, src)
              }}
            >
              {alt || "image"}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
