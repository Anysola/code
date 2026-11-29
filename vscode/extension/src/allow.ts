// What the chat page may ask the host for. No imports: the test reads this file too.

/** Every host command the page calls (`invoke("...")` in vscode/panel/src); test/allow.test.ts keeps the two lists equal. */
export const PAGE_INVOKES: ReadonlySet<string> = new Set([
  "account",
  "auth_status",
  "compact",
  "device_revoke",
  "devices",
  "folder_info",
  "interrupt",
  "limits_redeem",
  "login_cancel",
  "login_start",
  "login_wait",
  "logout",
  "open_in_editor",
  "open_session",
  "palette",
  "project_files",
  "prompt",
  "queue_cancel",
  "reply_form",
  "reply_permission",
  "reply_question",
  "resend",
  "run_command",
  "select_agent",
  "select_model",
  "sessions",
  "set_mode",
  "transcript",
  "trust",
  "trust_answer",
])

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
  }
  return null
}
