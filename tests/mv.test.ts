import assert from "node:assert/strict"
import { expect, test } from "vitest"
import { bootPage } from "./browser.ts"

type ScriptLoadEvent = { target: { localName: string; src: string } }
type Listener = (event?: ScriptLoadEvent) => void

function loadManagers(globals: Record<string, unknown>, engine: "MV" | "MZ" = "MV") {
  const listeners = new Map<string, Listener>()
  bootPage({
    Utils: { RPGMAKER_NAME: engine },
    document: {
      readyState: "loading",
      currentScript: { dataset: { audio: "ogg" } },
      addEventListener: (name: string, listener: Listener) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name)
    },
    ...globals
  })
  const ready = listeners.get("DOMContentLoaded")
  assert.ok(ready)
  if (engine === "MZ") ready() // MZ inserts its engine scripts dynamically.
  const load = listeners.get("load")
  assert.ok(load)
  const script = engine === "MV" ? "rpg_managers" : "rmmz_managers"
  load({ target: { localName: "script", src: `https://game.example/js/${script}.js` } })
  return ready
}

test("MV plugin slot checks follow the same web storage as normal saves", () => {
  const slots = new Map<string | number, string>()
  const manager = {
    isLocalMode: () => true,
    localFileExists(_id: number | string): boolean {
      throw new Error("filesystem lookup")
    },
    webStorageExists(id: number | string) {
      return slots.has(id)
    },
    save(id: number | string, value: string) {
      if (this.isLocalMode()) throw new Error("filesystem write")
      slots.set(id, value)
    }
  }
  loadManagers({ StorageManager: manager })
  for (const id of [1, "_by_globaldata"]) {
    expect(manager.localFileExists(id)).toBe(false)
    manager.save(id, "progress")
    expect(manager.localFileExists(id)).toBe(true)
  }
})

test("MZ selects its browser storage without installing MV plugin hooks", () => {
  const manager = { isLocalMode: () => true }
  const plugins = {
    setup: (list: { name: string; status: boolean }[]) => list.filter((p) => p.status)
  }
  loadManagers({ StorageManager: manager, PluginManager: plugins }, "MZ")
  expect(manager.isLocalMode()).toBe(false)
  expect(plugins.setup([{ name: "BY_Preload", status: true }])).toHaveLength(1)
})

test("MV can filter preload plugins and select Ogg without a script loader", () => {
  const PluginManager = {
    setup(plugins: { name: string; status: boolean }[]) {
      return plugins.filter((plugin) => plugin.status)
    }
  }
  const AudioManager = { audioFileExt: () => ".m4a" }
  const ready = loadManagers({ PluginManager, AudioManager, WebAudio: { canPlayOgg: () => true } })
  const other = { name: "Other", status: true }
  expect(PluginManager.setup([{ name: "BY_Preload", status: true }, other])).toStrictEqual([other])
  expect(AudioManager.audioFileExt()).toBe(".ogg")
  ready()
})

test("MV queues scripts without inventing a missing setup method or requiring audio support", () => {
  const calls: string[] = []
  type Manager = { loadScript: (this: Manager, name: string) => void; setup?: unknown }
  function loadScript(this: Manager, name: string) {
    expect(this).toBe(PluginManager)
    calls.push(name)
  }
  const PluginManager: Manager = { loadScript }
  const ready = loadManagers({ PluginManager })
  expect(PluginManager.setup).toBeUndefined()
  PluginManager.loadScript("one.js")
  PluginManager.loadScript("two.js")
  expect(calls).toStrictEqual([])
  ready()
  expect(calls).toStrictEqual(["one.js", "two.js"])
  expect(PluginManager.loadScript).toBe(loadScript)
})
