import { createFiles } from "./files.ts"

export function createRuntime(page: URL, { audio }: DOMStringMap) {
  if (page.protocol !== "http:" && page.protocol !== "https:") {
    throw new Error("RMGVM: serve the game directory over HTTP(S), not file://")
  }
  const base = new URL(".", page)
  return {
    base: base.href,
    entry: decodeURIComponent(page.pathname.slice(base.pathname.length)) || "index.html",
    audio,
    ...createFiles(base)
  }
}

export type GameRuntime = ReturnType<typeof createRuntime>
