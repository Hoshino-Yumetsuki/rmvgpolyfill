import { createPath, gameRoot as root, slashes } from "./path.ts"

type Entry = { type: "file" | "directory"; size?: number }
type EncodingOptions = string | { encoding?: string | null } | null

// The standard save directory and MV/MZ save files in custom locations belong to the player.
function isSavePath(key: string) {
  return (
    key === "save" || key.startsWith("save/") || /\.(?:rpgsave|rmmzsave)(?:\.bak|_)?$/i.test(key)
  )
}

const parentKey = (key: string) => key.slice(0, Math.max(0, key.lastIndexOf("/")))

function error(code: string, syscall: string, value: string, detail?: string) {
  return Object.assign(new Error(`${code}: ${syscall} '${value}'${detail ? `: ${detail}` : ""}`), {
    code,
    syscall,
    path: value
  })
}

function utf8(options?: EncodingOptions) {
  const encoding = typeof options === "string" ? options : options?.encoding
  if (encoding == null) return false
  if (typeof encoding === "string" && /^utf-?8$/i.test(encoding)) return true
  throw new TypeError(`Unsupported encoding: ${encoding}`)
}

function bytesFromString(binary: string) {
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i) & 0xff
  return bytes
}

export function createFiles(base: URL) {
  let decoder: TextDecoder | undefined
  const path = createPath(root)
  const { normalize, resolve } = path

  const seed = new Map<string, Entry>([["", { type: "directory" }]])
  const misses = new Set<string>()
  const contents = new Map<string, string | null>()

  function resourceURL(key: string) {
    const url = new URL(base)
    url.pathname += key.split("/").map(encodeURIComponent).join("/")
    return url
  }

  function request(
    method: "GET" | "HEAD",
    url: URL,
    syscall: string,
    value: string,
    { binary = false, slashRedirect = false } = {}
  ) {
    if (
      url.origin !== location.origin ||
      url.origin !== base.origin ||
      !/^https?:$/.test(url.protocol) ||
      !url.pathname.startsWith(base.pathname) ||
      /%2f|%5c/i.test(url.pathname.slice(base.pathname.length)) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw error("EACCES", syscall, value)

    const xhr = new XMLHttpRequest()
    xhr.open(method, url.href, false)
    // Synchronous window XHR cannot use responseType = 'arraybuffer'.
    if (binary) xhr.overrideMimeType("text/plain; charset=x-user-defined")
    try {
      xhr.send()
    } catch (cause) {
      throw Object.assign(error("EIO", syscall, value), { cause })
    }
    // XHR follows redirects before exposing the final URL. Only a directory's slash redirect is expected.
    if (
      xhr.responseURL &&
      xhr.responseURL !== url.href &&
      !(slashRedirect && xhr.responseURL === `${url.href}/`)
    )
      throw error("EACCES", syscall, value)
    return xhr
  }

  const ok = (xhr: XMLHttpRequest) => xhr.status >= 200 && xhr.status < 300
  const absent = (xhr: XMLHttpRequest) => xhr.status === 404 || xhr.status === 410

  function remember(key: string, type: Entry["type"]) {
    const entry: Entry = { type }
    seed.set(key, entry)
    for (let parent = parentKey(key); !seed.has(parent); parent = parentKey(parent)) {
      seed.set(parent, { type: "directory" })
    }
    return entry
  }

  function packaged(key: string, syscall: string, value: string) {
    if (isSavePath(key)) return
    const known = seed.get(key)
    if (known) return known
    if (misses.has(key)) return

    const url = resourceURL(key)
    const xhr = request("HEAD", url, syscall, value, { slashRedirect: true })
    if (xhr.responseURL === `${url.href}/`) return remember(key, "directory")
    if (absent(xhr)) {
      misses.add(key)
      return
    }
    if (!ok(xhr)) throw error("EIO", syscall, value, `HTTP ${xhr.status}`)
    const entry = remember(key, "file")
    entry.size = contentLength(xhr)
    return entry
  }

  function contentLength(xhr: XMLHttpRequest) {
    const length = xhr.getResponseHeader("Content-Length")
    const size = Number(length)
    if (
      length &&
      !xhr.getResponseHeader("Content-Encoding") &&
      Number.isSafeInteger(size) &&
      size >= 0
    ) {
      return size
    }
  }

  function resolveAsset(relative: string): string | null {
    const input = slashes(relative)
    if (input.startsWith("/") || /[\0\uD800-\uDFFF]/u.test(input)) return null
    const key = normalize(input)
    if (key === "." || key === ".." || key.startsWith("../") || key.endsWith("/")) return null
    return packaged(key, "resolveAsset", relative)?.type === "file" ? key : null
  }

  function locate(value: string, syscall: string) {
    const input = slashes(value)
    if (!input || /[\0\uD800-\uDFFF]/u.test(input)) throw error("EINVAL", syscall, value)
    const absolute = resolve(input)
    if (absolute === root) return ""
    if (!absolute.startsWith(`${root}/`)) throw error("EACCES", syscall, value)
    return absolute.slice(root.length + 1)
  }

  function requireEntry(key: string, syscall: string, value: string) {
    const entry = packaged(key, syscall, value)
    if (entry) return entry
    if (!isSavePath(key)) {
      for (let parent = parentKey(key); parent; parent = parentKey(parent)) {
        if (packaged(parent, syscall, value)?.type === "file")
          throw error("ENOTDIR", syscall, value)
      }
    }
    throw error("ENOENT", syscall, value)
  }

  function readSeed(source: string, syscall: string, value: string) {
    if (!contents.has(source)) {
      const xhr = request("GET", resourceURL(source), syscall, value, { binary: true })
      if (!ok(xhr) && !absent(xhr)) throw error("EIO", syscall, value, `HTTP ${xhr.status}`)
      contents.set(source, absent(xhr) ? null : xhr.responseText)
    }
    const binary = contents.get(source)
    if (binary === null) throw error("ENOENT", syscall, value)
    return binary!
  }

  function readFileSync(value: string, options?: null | { encoding?: null }): Uint8Array
  function readFileSync(value: string, options: string | { encoding: string }): string
  function readFileSync(value: string, options?: EncodingOptions): string | Uint8Array
  function readFileSync(value: string, options?: EncodingOptions): string | Uint8Array {
    const key = locate(value, "read")
    const text = utf8(options)
    const entry = requireEntry(key, "read", value)
    if (entry.type === "directory") throw error("EISDIR", "read", value)
    const bytes = bytesFromString(readSeed(key, "read", value))
    if (!text) return bytes
    if (typeof TextDecoder !== "function")
      throw error("ENOTSUP", "read", value, "TextDecoder is unavailable")
    decoder ??= new TextDecoder("utf-8", { ignoreBOM: true })
    return decoder.decode(bytes)
  }

  const fs = {
    existsSync(value: string) {
      let key: string
      try {
        key = locate(value, "exists")
      } catch {
        return false
      }
      return !!packaged(key, "exists", value)
    },
    statSync(value: string) {
      const key = locate(value, "stat")
      const entry = requireEntry(key, "stat", value)
      return {
        isDirectory: () => entry.type === "directory",
        isFile: () => entry.type === "file",
        get size() {
          return entry.type === "directory"
            ? 0
            : (entry.size ?? readSeed(key, "stat", value).length)
        }
      }
    },
    readFileSync
  }
  return { fs, path, resolveAsset }
}
