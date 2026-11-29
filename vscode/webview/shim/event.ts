import { onCore } from "./host"

export type UnlistenFn = () => void
export type Event<T> = { event: string; id: number; payload: T }

// The extension only forwards the host's `core` events, so that is the only name delivered.
export function listen<T>(event: string, handler: (e: Event<T>) => void): Promise<UnlistenFn> {
  if (event !== "core") return Promise.resolve(() => {})
  const off = onCore((payload) => handler({ event, id: 0, payload: payload as T }))
  return Promise.resolve(off)
}
