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
  const { DataManager, StorageManager } = game
  if (DataManager?.loadSavefileInfo && StorageManager?.exists) {
    // The game's browser branch references an unbound globalInfo. Read its own slot index instead.
    DataManager.isThisGameFile = function (id) {
      if (!game.$dataSystem || !StorageManager.exists(id)) return false
      const slot = this.loadSavefileInfo(id)
      return !!slot && slot.globalId === this._globalId && slot.title === game.$dataSystem.gameTitle
    }
  }
  installed = true
}
