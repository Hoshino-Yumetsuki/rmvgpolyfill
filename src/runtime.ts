import { createFiles } from "./files.ts"

export function createRuntime(page: URL, { id, audio }: DOMStringMap) {
  if (page.protocol !== "http:" && page.protocol !== "https:") {
    throw new Error("RMGVM: serve the game directory over HTTP(S), not file://")
  }
  const base = new URL(".", page)
  const config = {
    base: base.href,
    entry: decodeURIComponent(page.pathname.slice(base.pathname.length)) || "index.html",
    id: id || base.pathname,
    audio
  }
  return { ...config, ...createFiles(config) }
}

export type GameRuntime = ReturnType<typeof createRuntime>
