import assert from "node:assert/strict"
import { expect, test } from "vitest"
import { bootPage } from "./browser.ts"

type ScriptLoadEvent = { target: { localName: string; src: string } }
type Listener = (event?: ScriptLoadEvent) => void

function loadManagers(globals: Record<string, unknown>) {
  const listeners = new Map<string, Listener>()
  bootPage({
    Utils: { RPGMAKER_NAME: "MV" },
    document: {
      readyState: "loading",
      currentScript: { dataset: { audio: "ogg" } },
      addEventListener: (name: string, listener: Listener) => listeners.set(name, listener),
      removeEventListener: (name: string) => listeners.delete(name)
    },
    ...globals
  })
  const load = listeners.get("load")
  assert.ok(load)
  load({ target: { localName: "script", src: "https://game.example/js/rpg_managers.js" } })
  const ready = listeners.get("DOMContentLoaded")
  assert.ok(ready)
  return ready
}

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
