import assert from "node:assert/strict"
import { expect, test } from "vitest"
import type { GameRuntime } from "../src/runtime.ts"
import { bootPage, type ScriptDataset } from "./browser.ts"

const base = "https://game.example/releases/demo/"
const checkpoint = "测试点/Café #%.rpgsave"
const png = "img/Faces/Sample.png"
const save = "save/File1.rpgsave"
const bundled = new Map([
  [save, Buffer.from("MV save")],
  [checkpoint, Buffer.from("旧存档\uFEFF🌿")],
  [png, Buffer.from([0x00, 0x89, 0xff, 0x0a])]
])

function fixture() {
  const files = new Map<string, string>()
  const requests: string[] = []
  const redirects = new Map<string, string>()
  const directories = new Set(["save/", "img/Faces/", "测试点/"])
  const storage = {
    full: false,
    getItem: (key: string) => files.get(key) ?? null,
    setItem(key: string, contents: string) {
      if (this.full) throw new DOMException("Save storage is full", "QuotaExceededError")
      files.set(key, contents)
    }
  }
  class XMLHttpRequest {
    method = ""
    url = ""
    binary = false
    length: string | null = null
    responseURL = ""
    status = 0
    responseText = ""

    open(method: string, url: string, async: boolean) {
      expect(async).toBe(false)
      this.method = method
      this.url = url
    }
    overrideMimeType(value: string) {
      this.binary = value.includes("charset=x-user-defined")
    }
    getResponseHeader(name: string) {
      return name === "Content-Length" ? this.length : null
    }
    send() {
      requests.push(`${this.method} ${this.url}`)
      expect(this.url.startsWith(base)).toBe(true)
      let relative = decodeURIComponent(this.url.slice(base.length))
      this.responseURL = redirects.get(relative) ?? this.url
      if (this.method === "HEAD" && directories.has(`${relative}/`)) {
        relative += "/"
        this.responseURL = `${this.url}/`
      }
      const bytes = bundled.get(relative)
      this.status = bytes ? 200 : directories.has(relative) ? 403 : 404
      this.length = bytes ? String(bytes.length) : null
      this.responseText =
        !bytes || this.method === "HEAD"
          ? ""
          : this.binary
            ? Array.from(bytes, (byte) =>
                String.fromCharCode(byte < 128 ? byte : byte + 0xf700)
              ).join("")
            : bytes.toString("utf8")
    }
  }
  function boot(dataset: ScriptDataset = {}, page = "index.html") {
    const { evaluate } = bootPage({ localStorage: storage, XMLHttpRequest }, dataset, base + page)
    return evaluate("RMGVM") as GameRuntime
  }
  return { boot, requests, storage, redirects }
}

test("stat and module-style resolution probe exact filenames; reads fetch bytes once", () => {
  const { boot, requests } = fixture()
  const { fs, path, resolveAsset } = boot()
  expect(requests).toStrictEqual([])
  const folder = path.join(path.dirname("\\game\\index.html"), "save/")
  expect(folder).toBe("/game/save/")
  expect(path.normalize("save\\.\\nest\\..\\")).toBe("save/")
  expect(path.extname("测试点\\.checkpoint")).toBe("")
  expect(path.resolve("save", "..", "img")).toBe("/game/img")
  expect(resolveAsset("img\\Faces\\.\\Sample.png")).toBe(png)
  expect(fs.statSync(png).size).toBe(4)
  expect(fs.statSync(png).isFile()).toBe(true)
  expect(fs.existsSync("img/Faces/sample.png")).toBe(false)
  expect(resolveAsset("img/Faces/sample.png")).toBeNull()
  expect(requests).toStrictEqual([`HEAD ${base}${png}`, `HEAD ${base}img/Faces/sample.png`])
  const bytes = fs.readFileSync(png)
  expect(bytes.constructor.name).toBe("Uint8Array")
  bytes[1] = 0
  expect(Array.from(fs.readFileSync(png))).toStrictEqual([0x00, 0x89, 0xff, 0x0a])
  expect(fs.readFileSync(folder + "File1.rpgsave", { encoding: "utf8" })).toBe("MV save")
  expect(fs.readFileSync(checkpoint, "utf-8")).toBe("旧存档\uFEFF🌿")
  expect(resolveAsset(checkpoint.normalize("NFD"))).toBeNull()
  const encoded = "%E6%B5%8B%E8%AF%95%E7%82%B9/Caf%C3%A9%20%23%25.rpgsave"
  expect(requests.slice(2, 7)).toStrictEqual([
    `GET ${base}${png}`,
    `HEAD ${base}${save}`,
    `GET ${base}${save}`,
    `HEAD ${base}${encoded}`,
    `GET ${base}${encoded}`
  ])
  expect(requests).toHaveLength(8)
})

test("a file and its inferred parents work without a listing, but destructive directory operations refuse partial data", () => {
  const { boot, requests } = fixture()
  const { fs } = boot()
  expect(fs.statSync("save").isDirectory()).toBe(true)
  expect(fs.readFileSync(save, "utf8")).toBe("MV save")
  expect(fs.readFileSync(png)).toHaveLength(4)
  expect(fs.statSync("img").isDirectory()).toBe(true)
  for (const action of [() => fs.rmdirSync("save"), () => fs.renameSync("save", "backup")]) {
    assert.throws(action, { code: "ENOTSUP" })
  }
  expect(requests.some((request) => request.startsWith("GET ") && request.endsWith("/"))).toBe(
    false
  )
  expect(fs.readFileSync(save, "utf8")).toBe("MV save")
  expect(fs.statSync("save").isDirectory()).toBe(true)
})

test("overlay writes and seeded tombstones survive reload without touching other games", () => {
  const { boot, requests } = fixture()
  const { fs } = boot()
  fs.writeFileSync("save/New.rpgsave", "新存档")
  fs.writeFileSync("/game/save/File1.rpgsave", "replacement", { encoding: "utf8" })
  expect(fs.readFileSync(save, "utf8")).toBe("replacement")
  boot().fs.unlinkSync(save)
  expect(requests.every((line) => line.startsWith("HEAD "))).toBe(true)

  const reload = boot().fs
  expect(reload.readFileSync("save/New.rpgsave", "utf8")).toBe("新存档")
  expect(reload.existsSync(save)).toBe(false)
  assert.throws(() => reload.readFileSync(save), { code: "ENOENT" })
  expect(boot({}, "alternate-entry.html").fs.readFileSync("save/New.rpgsave", "utf8")).toBe(
    "新存档"
  )
  expect(boot({ id: "other-game" }).fs.readFileSync(save, "utf8")).toBe("MV save")
})

test("rename can replace a save atomically and retain a bundled source after reload", () => {
  const { boot, requests, storage } = fixture()
  const { fs } = boot()
  const to = "save/File1.rpgsave.bak"
  fs.writeFileSync(to, "old backup")
  storage.full = true
  assert.throws(() => fs.renameSync(save, to), { name: "QuotaExceededError" })
  assert.throws(() => fs.writeFileSync("save/new.rpgsave", "not committed"), {
    name: "QuotaExceededError"
  })
  expect(fs.existsSync(save)).toBe(true)
  expect(boot().fs.existsSync("save/new.rpgsave")).toBe(false)
  expect(boot().fs.readFileSync(to, "utf8")).toBe("old backup")
  storage.full = false
  fs.renameSync(save, to)
  expect(requests.every((line) => line.startsWith("HEAD "))).toBe(true)

  const reload = boot().fs
  expect(reload.existsSync(save)).toBe(false)
  expect(reload.readFileSync(to, "utf8")).toBe("MV save")
  reload.unlinkSync(to)
  expect(boot().fs.existsSync(to)).toBe(false)
})

test("overlay directory mutations keep exact names and byte views across reloads", () => {
  const { boot } = fixture()
  const { fs } = boot()
  fs.mkdirSync("save/pending/events", { recursive: true })
  const payload = Uint8Array.of(0xff, 0x00, 0x87, 0x0a)
  fs.writeFileSync("save/pending/events/run.bin", payload.subarray(1, 3))
  assert.throws(() => fs.rmdirSync("save/pending"), { code: "ENOTEMPTY" })
  fs.renameSync("save/pending", "save/Complete")
  const reload = boot().fs
  expect(reload.existsSync("save/pending")).toBe(false)
  expect(reload.existsSync("save/complete")).toBe(false)
  const file = "save/Complete/events/run.bin"
  expect(Array.from(reload.readFileSync(file))).toStrictEqual([0x00, 0x87])
  expect(reload.statSync(file).size).toBe(2)
  reload.unlinkSync(file)
  reload.rmdirSync("save/Complete/events")
  reload.rmdirSync("save/Complete")
  expect(boot().fs.existsSync("save/Complete")).toBe(false)
})

test("paths cannot escape the game or accept off-base redirects", () => {
  const { boot, requests, redirects } = fixture()
  const { fs, resolveAsset } = boot()
  expect(fs.existsSync("/game/../outside")).toBe(false)
  expect(fs.existsSync("/GAME")).toBe(false)
  expect(resolveAsset("../img/Faces/Sample.png")).toBeNull()
  assert.throws(() => fs.writeFileSync("../outside", "escape"), { code: "EACCES" })
  assert.throws(() => fs.readFileSync("/game-sibling/save/File1.rpgsave"), { code: "EACCES" })
  expect(requests).toStrictEqual([])
  redirects.set(save, new URL("../File1.rpgsave", base).href)
  assert.throws(() => fs.readFileSync(save), { code: "EACCES" })
  expect(requests).toStrictEqual([`HEAD ${base}${save}`])
})
