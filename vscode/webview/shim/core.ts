import { request } from "./host"

export function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return request("invoke", { cmd, args: args ?? {} }) as Promise<T>
}
