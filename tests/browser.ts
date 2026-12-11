import { readFileSync } from "node:fs"
import { createContext, runInContext } from "node:vm"

const bundle = readFileSync(new URL("../dist/rmvgpolyfill.js", import.meta.url), "utf8")

export type ScriptDataset = { id?: string; audio?: string }

export function bootPage(
  globals: Record<string, unknown> = {},
  dataset: ScriptDataset = {},
  href = "https://game.example/index.html"
) {
  const store = new Map<string, string>()
  const sandbox = {
    URL,
    TextDecoder,
    TextEncoder,
    AbortController,
    atob,
    btoa,
    location: new URL(href),
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value)
    },
    document: {
      currentScript: { dataset },
      readyState: "loading",
      addEventListener() {},
      removeEventListener() {}
    },
    ...globals
  }
  const context = createContext(Object.assign(sandbox, { window: globals.window ?? sandbox }))
  function load() {
    runInContext(bundle, context, { filename: "rmvgpolyfill.js" })
  }
  // Keep dynamically evaluated game code untyped until a test selects the API it exercises.
  function evaluate(source: string): unknown {
    return runInContext(source, context)
  }
  load()
  return { evaluate, load }
}
