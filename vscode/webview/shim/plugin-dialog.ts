import { request } from "./host"

export type OpenDialogOptions = {
  directory?: boolean
  multiple?: boolean
  title?: string
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

export function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  return request("dialog.open", { options }) as Promise<string | string[] | null>
}
