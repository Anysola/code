import { request } from "./host"

export async function openUrl(url: string | URL): Promise<void> {
  await request("opener.url", { url: String(url) })
}
