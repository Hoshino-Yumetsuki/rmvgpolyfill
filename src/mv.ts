interface Plugin {
  name: string
  status: boolean
}

interface PluginManager {
  setup?: (this: PluginManager, plugins: Plugin[], ...args: unknown[]) => unknown
  loadScript?: (this: PluginManager, name: string, ...args: unknown[]) => unknown
}

interface MVGlobals {
  Utils?: { RPGMAKER_NAME?: string }
  PluginManager?: PluginManager
  AudioManager?: { audioFileExt?: (...args: unknown[]) => string }
  WebAudio?: { canPlayOgg?(): boolean }
}

export function installMV(audio?: string) {
  if (
    document.readyState !== "loading" ||
    typeof document.addEventListener !== "function" ||
    typeof document.removeEventListener !== "function"
  )
    return

  let flushPlugins: (() => void) | undefined
  function onScriptLoad(event: Event) {
    const target = event.target as HTMLScriptElement | null
    if (target?.localName !== "script" || !/^[^?#]*\/rpg_managers\.js(?:[?#]|$)/.test(target.src))
      return

    const { Utils, PluginManager, AudioManager, WebAudio } = globalThis as MVGlobals
    if (Utils?.RPGMAKER_NAME !== "MV") return
    document.removeEventListener("load", onScriptLoad, true)

    // The parser-blocking managers script has run, but main.js has not called setup yet.
    if (typeof PluginManager?.setup === "function") {
      const setup = PluginManager.setup
      PluginManager.setup = function (plugins, ...args) {
        // BY_Preload replaces MV's boot scene to scan asset directories. Keep MV's normal boot.
        for (const plugin of plugins) {
          if (plugin.name === "BY_Preload") plugin.status = false
        }
        return setup.call(this, plugins, ...args)
      }
    }
    if (typeof PluginManager?.loadScript === "function") {
      const loadScript = PluginManager.loadScript
      let queue: (() => void)[] | undefined = []
      const enqueue: typeof loadScript = function (this: PluginManager, ...args) {
        if (!queue) return loadScript.apply(this, args)
        queue.push(() => loadScript.apply(this, args))
      }
      PluginManager.loadScript = enqueue
      flushPlugins = () => {
        const pending = queue
        queue = undefined
        if (PluginManager.loadScript === enqueue) PluginManager.loadScript = loadScript
        // Ordered external scripts inserted here still delay window.load.
        pending?.forEach((load) => load())
      }
    }
    if (
      audio === "ogg" &&
      typeof AudioManager?.audioFileExt === "function" &&
      typeof WebAudio?.canPlayOgg === "function"
    ) {
      const audioFileExt = AudioManager.audioFileExt
      AudioManager.audioFileExt = function (...args) {
        return WebAudio.canPlayOgg?.() ? ".ogg" : audioFileExt.apply(this, args)
      }
    }
  }

  document.addEventListener("load", onScriptLoad, true)
  document.addEventListener(
    "DOMContentLoaded",
    () => {
      document.removeEventListener("load", onScriptLoad, true)
      flushPlugins?.()
    },
    { once: true }
  )
}
