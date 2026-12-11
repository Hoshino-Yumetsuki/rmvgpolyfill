import assert from "node:assert/strict"
import { expect, test } from "vitest"
import type { GameRuntime } from "../src/runtime.ts"
import { bootPage } from "./browser.ts"

type NWEvent = "close" | "focus" | "blur"
type NWListener = (this: NWWindow) => void
interface NWWindow {
  close(force?: boolean): void
  on(event: NWEvent, listener: NWListener): this
  once(event: NWEvent, listener: NWListener): this
  removeListener(event: NWEvent, listener: NWListener): this
  removeAllListeners(): this
}

type HttpInput = string | { protocol: string; hostname: string; path: string }
interface EncodedResponse {
  on(event: "data", listener: (chunk: string) => void): this
  once(event: "end", listener: () => void): this
}
interface HttpResponse {
  statusCode: number
  setEncoding(encoding: "utf8"): EncodedResponse
}
interface HttpRequest {
  once(event: "error", listener: (error: unknown) => void): this
  destroy(): void
}
type HttpGet = (input: HttpInput, callback?: (response: HttpResponse) => void) => HttpRequest

interface GameRequire {
  (name: "path"): GameRuntime["path"]
  (name: "fs"): GameRuntime["fs"]
  (name: "http"): { get: HttpGet }
  (name: string): unknown
  resolve(name: string): string
}

function launch(files: Record<string, string> = {}, globals: Record<string, unknown> = {}) {
  const base = "https://game.example/releases/mv/"
  class XMLHttpRequest {
    method = ""
    responseURL = ""
    responseText = ""
    status = 0

    open(method: string, url: string) {
      this.method = method
      this.responseURL = String(url)
    }
    getResponseHeader() {
      return null
    }
    overrideMimeType() {}
    send() {
      const name = decodeURIComponent(this.responseURL.slice(base.length))
      this.status = Object.hasOwn(files, name) ? 200 : 404
      this.responseText =
        this.method === "GET" ? Buffer.from(files[name] ?? "").toString("latin1") : ""
    }
  }
  const page = bootPage({ XMLHttpRequest, ...globals }, {}, base + "index.html")
  return { ...page, require: page.evaluate("require") as GameRequire }
}

test("desktop detection and NW window methods do not switch classic UMD plugins to CommonJS", () => {
  let focusCount = 0
  let closeCount = 0
  const warnings: string[] = []
  const { evaluate } = launch(
    {},
    {
      window: {
        focus: () => {
          focusCount++
        },
        close: () => {
          closeCount++
        },
        closed: false
      },
      console: { warn: (message: string) => warnings.push(message) }
    }
  )
  const pluginDirectory = evaluate(`
    (function (plugin) {
      if (typeof exports === 'object' && typeof module !== 'undefined') module.exports = plugin;
      else window.plugin = plugin;
    })(function () {
      if (typeof require !== 'function' || typeof process !== 'object') throw new Error('not desktop');
      const gui = require('nw.gui');
      gui.Window.get().focus();
      if (process.platform === 'darwin') new gui.Menu({type: 'menubar'});
      nw.Window.get(window).showDevTools();
      nw.App.quit();
      return require('path').dirname(process.mainModule.filename);
    });
    window.plugin();
  `)
  expect(pluginDirectory).toBe("/game")
  expect(evaluate("process.cwd()")).toBe("/game")
  expect(focusCount).toBe(1)
  expect(closeCount).toBe(1)
  expect(warnings[0]).toMatch(/browser.*Developer Tools/)
  expect(warnings[1]).toMatch(/close it from the browser UI/)
  assert.throws(() => evaluate("nw.Window.get().resizeTo(800, 600)"), {
    code: "ERR_RMGVM_UNSUPPORTED"
  })
})

test("classic plugins skip their command-line entry point on an HTML game page", () => {
  const { evaluate } = launch({ "entry.js": "module.exports = require.main.filename;" })
  const result = evaluate(`
    if (typeof require.main !== 'undefined' && require.main === module) require('commander');
    require('./entry') === process.mainModule.filename;
  `)
  expect(result).toBe(true)
})

test("the MZ startup hook can register without closing the window, then quit without re-emitting close", () => {
  let closes = 0
  const { evaluate } = launch(
    {},
    {
      window: {
        close() {
          closes++
        },
        closed: true
      }
    }
  )
  evaluate('nw.Window.get().on("close", () => nw.App.quit());')
  expect(closes).toBe(0)
  evaluate('require("nw.gui").Window.get().close()')
  expect(closes).toBe(1)
})

test("NW close listeners can defer closing, force it, or let the next close proceed", () => {
  let closes = 0
  const { evaluate } = launch(
    {},
    {
      window: {
        close() {
          closes++
        },
        closed: true
      }
    }
  )
  const win = evaluate("nw.Window.get()") as NWWindow
  let calls = 0
  function defer(this: NWWindow) {
    expect(this).toBe(win)
    calls++
  }
  expect(win.on("close", defer)).toBe(win)
  win.close()
  expect(calls).toBe(1)
  expect(closes).toBe(0)
  win.close(true)
  expect(calls).toBe(1)
  expect(closes).toBe(1)
  win.removeListener("close", defer).once("close", function () {
    this.close(true)
  })
  win.close()
  win.close()
  expect(closes).toBe(3)
})

test("NW focus and blur listeners follow the browser window until removed", () => {
  const window = new EventTarget()
  const { evaluate } = launch({}, { window })
  const win = evaluate("nw.Window.get()") as NWWindow
  const seen: string[] = []
  win
    .on("focus", function () {
      expect(this).toBe(win)
      seen.push("focus")
    })
    .once("blur", () => seen.push("blur"))
  window.dispatchEvent(new Event("focus"))
  window.dispatchEvent(new Event("blur"))
  window.dispatchEvent(new Event("blur"))
  win.removeAllListeners()
  window.dispatchEvent(new Event("focus"))
  expect(seen).toStrictEqual(["focus", "blur"])
})

test("CommonJS resolves bundled package entries, nested dependencies and cycles against the requiring file", () => {
  const { require } = launch({
    "launch/local.js": 'module.exports = require("@tools/paint");',
    "node_modules/@tools/paint/package.json": '{"main":"lib/entry"}',
    "node_modules/@tools/paint/lib/entry/index.cjs": `#!ignored
      exports.phase = 'loading';
      const counterpart = require('./counterpart');
      module.exports = function () {
        return [counterpart.saw, require('palette').color, __dirname, __filename].join(':');
      };
    `,
    "node_modules/@tools/paint/lib/entry/counterpart.js": `exports.saw = require('./index.cjs').phase;`,
    "node_modules/@tools/paint/node_modules/palette/index.json": '\uFEFF{"color":"blue"}',
    "node_modules/palette/index.json": '{"color":"red"}'
  })
  const paint = require("./launch/local") as () => string
  expect(paint()).toBe(
    "loading:blue:/game/node_modules/@tools/paint/lib/entry:/game/node_modules/@tools/paint/lib/entry/index.cjs"
  )
  expect(require("/game/launch/local.js")).toBe(paint)
  assert.throws(() => require("@TOOLS/PAINT"), { code: "MODULE_NOT_FOUND" })
  expect(require.resolve("@tools/paint")).toBe(
    "/game/node_modules/@tools/paint/lib/entry/index.cjs"
  )
})

test("CommonJS does not load native modules or paths outside the game, and failed evaluation can be retried", () => {
  const { require } = launch({
    "node_modules/native/index.node": "must not be evaluated",
    "launch/retry.js":
      'if (!globalThis.attempted) { globalThis.attempted = true; throw new Error("retry"); } module.exports = 42;'
  })
  assert.throws(() => require("native"), { code: "ERR_RMGVM_UNSUPPORTED" })
  assert.throws(() => require("node:child_process"), { code: "ERR_RMGVM_UNSUPPORTED" })
  assert.throws(() => require("unknown"), { code: "MODULE_NOT_FOUND" })
  assert.throws(() => require("../../launch/retry.js"), { code: "MODULE_NOT_FOUND" })
  assert.throws(() => require("./launch/retry"), /retry/)
  expect(require("./launch/retry")).toBe(42)
})

test("missing text codecs do not prevent host or binary file operations from loading", () => {
  const { require } = launch(
    { "asset.bin": "ok" },
    { TextEncoder: undefined, TextDecoder: undefined }
  )
  expect(require("path").resolve("save")).toBe("/game/save")
  const fs = require("fs")
  expect(Array.from(fs.readFileSync("asset.bin"))).toStrictEqual([111, 107])
  fs.writeFileSync("save.txt", "存档")
  expect(fs.readFileSync("save.txt", "utf8")).toBe("存档")
  assert.throws(() => fs.readFileSync("save.txt"), { code: "ENOTSUP" })
  assert.throws(() => fs.readFileSync("asset.bin", "utf8"), { code: "ENOTSUP" })
})

test("host shims load without script metadata or MV event hooks", () => {
  const { evaluate, require } = launch(
    {},
    { document: { readyState: "loading", currentScript: null } }
  )
  expect(evaluate("RMGVM.id")).toBe("/releases/mv/")
  expect(require("path").resolve("save")).toBe("/game/save")
})

test("a second classic script tag keeps the first tag's namespace and cached plugin state", () => {
  const document = { readyState: "loading", currentScript: { dataset: { id: "chapter-one" } } }
  const { evaluate, load } = launch(
    { "plugin.js": "module.exports = { starts: 0 };" },
    { document }
  )
  expect(evaluate("RMGVM.id")).toBe("chapter-one")
  expect(evaluate('++require("./plugin").starts')).toBe(1)

  document.currentScript = { dataset: { id: "chapter-two" } }
  load()
  expect(evaluate("RMGVM.id")).toBe("chapter-one")
  expect(evaluate('++require("./plugin").starts')).toBe(2)
})

test("a native NW.js game keeps its own module loader when the tag is present", () => {
  const process = { versions: { nw: "0.99.0" } }
  const require = (name: string) => `native:${name}`
  const { evaluate } = bootPage({ process, require }, {}, "file:///game/index.html")
  expect(evaluate('require("fs")')).toBe("native:fs")
  expect(evaluate("process")).toBe(process)
})

test(
  "http.get streams split UTF-8 and completes responses without a body",
  { timeout: 1000 },
  async () => {
    const requests: string[] = []
    const { require } = launch(
      {},
      {
        fetch: async (url: URL) => {
          requests.push(url.href)
          if (url.pathname.endsWith("/empty")) return new Response(null, { status: 204 })
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(Uint8Array.of(0xe5, 0x85))
                controller.enqueue(Uint8Array.of(0x89, 0x21))
                controller.close()
              }
            })
          )
        }
      }
    )
    const { get } = require("http")
    const collect = (input: HttpInput) =>
      new Promise<[number, string]>((resolve, reject) => {
        get(input, (response) => {
          let body = ""
          response
            .setEncoding("utf8")
            .on("data", (chunk) => {
              body += chunk
            })
            .once("end", () => resolve([response.statusCode, body]))
        }).once("error", reject)
      })
    expect(await collect("fixture")).toStrictEqual([200, "光!"])
    expect(
      await collect({ protocol: "https:", hostname: "game.example", path: "/empty" })
    ).toStrictEqual([204, ""])
    expect(requests).toStrictEqual([
      "https://game.example/releases/mv/fixture",
      "https://game.example/empty"
    ])
  }
)

test(
  "http.get reports fetch failures and aborts through the browser signal",
  { timeout: 1000 },
  async () => {
    const failure = new TypeError("Failed to fetch")
    const signals: AbortSignal[] = []
    const { require } = launch(
      {},
      {
        fetch: async (url: URL, { signal }: { signal: AbortSignal }): Promise<Response> => {
          if (url.pathname.endsWith("/fail")) throw failure
          signals.push(signal)
          return new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true })
          )
        }
      }
    )
    const { get } = require("http")
    const observed = await new Promise<unknown>((resolve) => get("/fail").once("error", resolve))
    expect(observed).toBe(failure)
    const pending = get("/slow", () => assert.fail("aborted request delivered a response"))
    const [signal] = signals
    assert.ok(signal)
    expect(signal.aborted).toBe(false)
    pending.destroy()
    expect(signal.aborted).toBe(true)
  }
)
