import assert from "node:assert/strict"
import { expect, test } from "vitest"
import type { GameRuntime } from "../src/runtime.ts"
import { bootPage } from "./browser.ts"

const base = "https://game.example/releases/demo/"
const textAsset = "data/Café #%.txt"
const png = "img/Faces/Sample.png"
const save = "save/File1.rpgsave"
const bundled = new Map([
  [save, Buffer.from("MV save")],
  ["save/shared.rmmzsave", Buffer.from("shared seed")],
  ["测试点/bundled.rpgsave", Buffer.from("bundled checkpoint")],
  [textAsset, Buffer.from("文本\uFEFF🌿")],
  [png, Buffer.from([0x00, 0x89, 0xff, 0x0a])]
])

function fixture() {
  const requests: string[] = []
  const redirects = new Map<string, string>()
  const directories = new Set(["save/", "img/Faces/", "测试点/"])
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
  function boot() {
    const { evaluate } = bootPage({ XMLHttpRequest }, {}, base + "index.html")
    return evaluate("RMGVM") as GameRuntime
  }
  return { boot, requests, redirects }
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
  expect(fs.readFileSync(textAsset, { encoding: "utf8" })).toBe("文本﻿🌿")
  expect(resolveAsset(textAsset.normalize("NFD"))).toBeNull()
  const encoded = "data/Caf%C3%A9%20%23%25.txt"
  expect(requests.slice(2)).toStrictEqual([
    `GET ${base}${png}`,
    `HEAD ${base}${encoded}`,
    `GET ${base}${encoded}`,
    `HEAD ${base}data/Cafe%CC%81%20%23%25.txt`
  ])
})

test("packaged saves are neither loaded nor probed by the read-only asset shim", () => {
  const { boot, requests } = fixture()
  const { fs, resolveAsset } = boot()
  for (const file of [
    save,
    "save/shared.rmmzsave",
    "save/anotherNewGame.rmmzsave",
    "save/plugin.dat",
    "测试点/bundled.rpgsave"
  ]) {
    expect(fs.existsSync(file)).toBe(false)
    expect(resolveAsset(file)).toBeNull()
  }
  assert.throws(() => fs.readFileSync(save), { code: "ENOENT" })
  expect(requests).toStrictEqual([])
})

test("paths cannot escape the game or accept off-base redirects", () => {
  const { boot, requests, redirects } = fixture()
  const { fs, resolveAsset } = boot()
  expect(fs.existsSync("/game/../outside")).toBe(false)
  expect(fs.existsSync("/GAME")).toBe(false)
  expect(resolveAsset("../img/Faces/Sample.png")).toBeNull()
  assert.throws(() => fs.readFileSync("/game-sibling/save/File1.rpgsave"), { code: "EACCES" })
  expect(requests).toStrictEqual([])
  redirects.set(png, new URL("../Sample.png", base).href)
  assert.throws(() => fs.readFileSync(png), { code: "EACCES" })
  expect(requests).toStrictEqual([`HEAD ${base}${png}`])
})
