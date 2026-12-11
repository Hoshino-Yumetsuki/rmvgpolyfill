import { createMainModule } from "./commonjs.ts"
import { events, unsupported } from "./events.ts"
import { createHttp } from "./http.ts"
import { gameRoot } from "./path.ts"
import type { GameRuntime } from "./runtime.ts"

function closeWindow() {
  window.close()
  if (!window.closed) {
    console.warn(
      "RMGVM: If the browser does not close this game tab, close it from the browser UI."
    )
  }
}

function devToolsInstruction() {
  console.warn(
    "RMGVM cannot inspect or control Developer Tools. Use your browser’s Developer Tools menu or shortcut."
  )
}

export function installHost(vm: GameRuntime) {
  const windowEvents = events("nw.Window", ["close", "focus", "blur"], {
    focus: () => window.focus(),
    // Unloading may mean reload or navigation. Only NW close requests are interceptable.
    close(force?: boolean) {
      if (force === true || !windowEvents.emit("close")) closeWindow()
    },
    reload: () => window.location.reload(),
    get isFullscreen() {
      return Boolean(document.fullscreenElement)
    },
    enterFullscreen() {
      const element = document.documentElement
      if (!element.requestFullscreen) throw unsupported("nw.Window.enterFullscreen")
      return element.requestFullscreen()
    },
    leaveFullscreen() {
      if (!document.exitFullscreen) throw unsupported("nw.Window.leaveFullscreen")
      return document.exitFullscreen()
    },
    toggleFullscreen() {
      return this.isFullscreen ? this.leaveFullscreen() : this.enterFullscreen()
    },
    moveTo() {
      throw unsupported("nw.Window.moveTo")
    },
    moveBy() {
      throw unsupported("nw.Window.moveBy")
    },
    resizeTo() {
      throw unsupported("nw.Window.resizeTo")
    },
    resizeBy() {
      throw unsupported("nw.Window.resizeBy")
    },
    isDevToolsOpen: devToolsInstruction,
    showDevTools: devToolsInstruction,
    closeDevTools: devToolsInstruction
  })
  for (const name of ["focus", "blur"]) {
    window.addEventListener?.(name, () => windowEvents.emit(name))
  }
  const nw = {
    App: { argv: [] as string[], quit: closeWindow },
    Window: {
      get(target: Window = window) {
        if (target !== window) throw unsupported("nw.Window.get", "supports only the game window")
        return windowEvents.api
      }
    },
    Menu: class {
      constructor() {
        throw unsupported("nw.Menu")
      }
    },
    Clipboard: {
      get() {
        throw unsupported("nw.Clipboard")
      }
    }
  }

  const builtins = new Map<string, unknown>([
    ["fs", vm.fs],
    ["path", vm.path],
    ["http", createHttp(vm.base)],
    ["nw", nw],
    ["nw.gui", nw]
  ])
  const mainModule = createMainModule(vm, builtins)
  Object.assign(globalThis, {
    require: mainModule.require,
    process: { mainModule, cwd: () => gameRoot, platform: "win32", exit: closeWindow },
    nw
  })
}
