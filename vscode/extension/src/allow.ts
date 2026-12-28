// What the chat page may ask the host for. No imports: the test reads this file too.

/** Every host command the page calls (`invoke("...")` in vscode/panel/src); test/allow.test.ts keeps the two lists equal. */
export const PAGE_INVOKES: ReadonlySet<string> = new Set([
  "account",
  "add_memory",
  "aside",
  "aside_cancel",
  "auth_status",
  "background_stop",
  "compact",
  "device_revoke",
  "devices",
  "export_session",
  "folder_info",
  "import_session",
  "interrupt",
  "limits_credits",
  "limits_redeem",
  "login_cancel",
  "login_start",
  "login_wait",
  "logout",
  "memory_files",
  "message_images",
  "open_in_editor",
  "open_session",
  "palette",
  "project_files",
  "prompt",
  "queue_cancel",
  "queue_send",
  "queue_steer",
  "reply_form",
  "reply_permission",
  "reply_question",
  "resend",
  "revert",
  "run_command",
  "select_agent",
  "select_model",
  "sessions",
  "set_mode",
  "transcript",
  "trust",
  "trust_answer",
  "unrevert",
])

const MODES: ReadonlySet<string> = new Set(["ask", "edits", "auto"])

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

/**
 * Why the page's invoke is refused, or null. A command the page does not use is refused even when the host has it
 * (the page is not trusted with the whole desktop surface), and a prompt always works in the window's folder:
 * `place` must be exactly "folder" (the host reads a missing place as a new worktree, so absent is refused too).
 */
export function refusal(cmd: string, args: Record<string, unknown>): string | null {
  if (!PAGE_INVOKES.has(cmd)) return "Not available here."
  if (cmd === "prompt" || cmd === "run_command") {
    const request = args.request
    if (!isObject(request)) return "Bad arguments."
    if (request.place !== "folder") return "Not available here."
    if (!MODES.has(request.mode as string)) return "Bad arguments."
  }
  // It decides whether money is spent: only a plain yes or no.
  if (cmd === "limits_credits" && typeof args.on !== "boolean") return "Bad arguments."
  // What runs a turn runs it under one of the picker's modes, as a prompt does.
  if ((cmd === "queue_send" || cmd === "resend") && !MODES.has(args.mode as string)) return "Bad arguments."
  // A `/memory` note goes to the folder's or the personal AGENTS.md only.
  if (cmd === "add_memory" && args.scope !== "project" && args.scope !== "personal") return "Bad arguments."
  return null
}
