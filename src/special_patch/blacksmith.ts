import type { Plugin } from "../engine.ts"

// Browser branches in the modified MV managers shipped with The Shimmering Horizon and Cursed Blacksmith.
interface BlacksmithGlobals {
  $dataSystem?: { gameTitle: string } | null
  DataManager?: {
    _globalId: string
    isThisGameFile(id: number): boolean
    loadSavefileInfo(id: number): { globalId: string; title: string } | null
  }
  StorageManager?: { exists(id: number): boolean }
  Scene_Boot?: { prototype: { _performPreload?: () => void; loadLive2DSprite?: () => void } }
  PreloadManager?: { start(): void }
  SceneManager?: {
    onKeyDown: (event: KeyboardEvent) => void
    errorLogSave: (error: unknown) => void
  }
}

let installed = false

export function installBlacksmithPatch(plugins: readonly Plugin[]) {
  if (
    installed ||
    !["AS_Setting", "AS_MeunTitle"].every((name) =>
      plugins.some((p) => p.status && p.name === name)
    )
  )
    return
  const game = globalThis as unknown as BlacksmithGlobals
  const { DataManager, StorageManager, SceneManager } = game
  // Plugin scripts define the boot methods after setup, but before the game's window.onload.
  window.addEventListener?.(
    "load",
    () => {
      const boot = game.Scene_Boot?.prototype
      if (boot?._performPreload && boot.loadLive2DSprite && game.PreloadManager) {
        // Queuing every battle animation and sound at boot can starve mandatory Live2D requests.
        boot._performPreload = function () {
          this.loadLive2DSprite!()
          game.PreloadManager!.start()
        }
      }
    },
    { once: true }
  )
  if (DataManager?.loadSavefileInfo && StorageManager?.exists) {
    // The game's browser branch references an unbound globalInfo. Read its own slot index instead.
    DataManager.isThisGameFile = function (id) {
      if (!game.$dataSystem || !StorageManager.exists(id)) return false
      const slot = this.loadSavefileInfo(id)
      return !!slot && slot.globalId === this._globalId && slot.title === game.$dataSystem.gameTitle
    }
  }
  if (SceneManager?.onKeyDown) {
    const onKeyDown = SceneManager.onKeyDown
    SceneManager.onKeyDown = function (event) {
      if (event.keyCode === 116 && !event.ctrlKey && !event.altKey) {
        event.preventDefault?.()
        window.location.reload()
      } else onKeyDown.call(this, event)
    }
  }
  if (SceneManager?.errorLogSave) {
    const errorLogSave = SceneManager.errorLogSave
    let reporting = false
    SceneManager.errorLogSave = function (error) {
      console.error(error)
      // An emergency save can itself fail and call this handler again.
      if (reporting) return
      reporting = true
      try {
        errorLogSave.call(this, error)
      } catch (logError) {
        console.warn("RMGVM: could not finish the game's desktop error report", logError)
      } finally {
        reporting = false
      }
    }
  }
  installed = true
}
