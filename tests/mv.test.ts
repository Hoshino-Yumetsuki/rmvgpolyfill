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

const blacksmithPlugins = ["AS_Setting", "AS_MeunTitle"].map((name) => ({ name, status: true }))

test("Blacksmith checks the slot and its MV metadata, including the shared slot", () => {
  const slots = new Set([1, 2, 3, 4, 999])
  const own = { globalId: "RPGMV", title: "Blacksmith" }
  const index: Record<number, typeof own> = {
    1: own,
    2: { ...own, title: "Other" },
    3: { ...own, globalId: "Other" },
    5: own,
    999: own
  }
  const DataManager = {
    _globalId: own.globalId,
    loadSavefileInfo: (id: number) => index[id],
    isThisGameFile(_id: number): boolean {
      throw new ReferenceError("globalInfo is not defined")
    }
  }
  const PluginManager = { setup(_plugins: typeof blacksmithPlugins) {} }
  loadManagers({
    DataManager,
    StorageManager: { exists: (id: number) => slots.has(id) },
    $dataSystem: { gameTitle: own.title },
    PluginManager
  })
  PluginManager.setup(blacksmithPlugins.map((p) => ({ ...p, status: p.name === "AS_Setting" })))
  expect(() => DataManager.isThisGameFile(1)).toThrow(ReferenceError)
  PluginManager.setup(blacksmithPlugins)
  expect([1, 2, 3, 4, 5, 999].map((id) => DataManager.isThisGameFile(id))).toStrictEqual([
    true,
    false,
    false,
    false,
    false,
    true
  ])
})

test("Blacksmith starts Live2D without queuing optional battle assets at boot", () => {
  const calls: string[] = []
  const window = new EventTarget()
  class Scene_Boot {
    loadLive2DSprite() {
      calls.push("models")
    }
    _performPreload() {
      calls.push("all battle assets")
    }
  }
  const PluginManager = { setup(_plugins: typeof blacksmithPlugins) {} }
  loadManagers({
    window,
    Scene_Boot,
    PluginManager,
    PreloadManager: { start: () => calls.push("ready") }
  })
  PluginManager.setup(blacksmithPlugins)
  window.addEventListener("load", () => new Scene_Boot()._performPreload())
  window.dispatchEvent(new Event("load"))
  expect(calls).toStrictEqual(["models", "ready"])
})

test("Blacksmith reloads the tab on F5 and can report an error even if desktop logging fails", () => {
  const seen: unknown[] = []
  const failure = new Error("load failed")
  const SceneManager = {
    onKeyDown(event: { keyCode: number; ctrlKey?: boolean; preventDefault?(): void }) {
      if (event.keyCode === 116 && !event.ctrlKey) throw new Error("missing chrome.runtime")
      seen.push(event.keyCode)
    },
    errorLogSave(_error: Error) {
      seen.push("emergency save")
      throw new TypeError("fs.mkdirSync is not a function")
    }
  }
  const PluginManager = { setup(_plugins: typeof blacksmithPlugins) {} }
  loadManagers({
    SceneManager,
    PluginManager,
    window: { location: { reload: () => seen.push("reload") } },
    console: { error: (error: unknown) => seen.push(error), warn() {} }
  })
  PluginManager.setup(blacksmithPlugins)
  SceneManager.onKeyDown({ keyCode: 116, preventDefault: () => seen.push("prevent") })
  SceneManager.onKeyDown({ keyCode: 119 })
  SceneManager.onKeyDown({ keyCode: 116, ctrlKey: true })
  SceneManager.errorLogSave(failure)
  expect(seen).toStrictEqual(["prevent", "reload", 119, 116, failure, "emergency save"])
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
