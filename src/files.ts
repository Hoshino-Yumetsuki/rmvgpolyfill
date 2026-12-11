import { createPath, gameRoot as root, slashes } from "./path.ts"

type Metadata = { name: string; shadow?: boolean; size?: number }
type Directory = Metadata & { type: "directory"; source?: never }
type FileEntry = Metadata & { type: "file" } & (
    | { source: string; text?: never; base64?: never }
    | { text: string; source?: never; base64?: never }
    | { base64: string; source?: never; text?: never }
  )
type Entry = FileEntry | Directory
type Overlay = Map<string, Entry | null>
type Move = [oldKey: string, newKey: string, entry: Entry]
type EncodingOptions = string | { encoding?: string | null } | null

const parentKey = (key: string) => key.slice(0, Math.max(0, key.lastIndexOf("/")))
const isDir = (entry: Entry | null | undefined): entry is Directory => entry?.type === "directory"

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

function encodeBytes(data: ArrayBufferView) {
  const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  let binary = ""
  for (let i = 0; i < view.length; i += 8192) {
    binary += String.fromCharCode(...view.subarray(i, i + 8192))
  }
  return btoa(binary)
}

export function createFiles({ base: baseURL, id }: { base: string; id: string }) {
  const storageKey = `rmgvm:fs:${id}`
  let encoder: TextEncoder | undefined
  let decoder: TextDecoder | undefined
  const base = new URL(baseURL)
  const path = createPath(root)
  const { normalize, resolve, basename } = path

  const seed = new Map<string, Entry>([["", { name: "", type: "directory" }]])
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
    const entry: Entry =
      type === "directory" ? { name: key, type } : { name: key, type, source: key }
    seed.set(key, entry)
    for (let parent = parentKey(key); !seed.has(parent); parent = parentKey(parent)) {
      seed.set(parent, { name: parent, type: "directory" })
    }
    return entry
  }

  function packaged(key: string, syscall: string, value: string) {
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
    return packaged(key, "resolveAsset", relative)?.source ?? null
  }

  function locate(value: string, syscall: string) {
    const input = slashes(value)
    if (!input || /[\0\uD800-\uDFFF]/u.test(input)) throw error("EINVAL", syscall, value)
    const absolute = resolve(input)
    if (absolute === root) return ""
    if (!absolute.startsWith(`${root}/`)) throw error("EACCES", syscall, value)
    return absolute.slice(root.length + 1)
  }

  let stored: string | null | undefined
  let overlay: Overlay | undefined
  function readOverlay(refresh = false) {
    if (overlay && !refresh) return overlay
    const raw = localStorage.getItem(storageKey)
    if (!overlay || raw !== stored) {
      overlay = new Map(JSON.parse(raw ?? "[]") as [string, Entry | null][])
      stored = raw
    }
    return overlay
  }

  globalThis.addEventListener?.("storage", (event) => {
    if (event.key === storageKey || event.key === null) overlay = undefined
  })

  // One storage write makes rename atomic and leaves both paths intact on quota errors.
  function persist(next: Overlay) {
    const serialized = JSON.stringify([...next])
    localStorage.setItem(storageKey, serialized)
    stored = serialized
    overlay = next
  }

  function get(entries: Overlay, key: string, syscall: string, value: string) {
    if (entries.has(key)) return entries.get(key)
    for (let parent = key; parent;) {
      parent = parentKey(parent)
      if (entries.has(parent) || seed.get(parent)?.type === "file") return null
    }
    return packaged(key, syscall, value)
  }

  function children(entries: Overlay, key: string, syscall: string, value: string) {
    if (!entries.has(key)) {
      throw error("ENOTSUP", syscall, value, "Cannot inspect the contents of a packaged directory")
    }
    const result = new Map<string, Entry>()
    for (const [child, entry] of entries) {
      if (entry && parentKey(child) === key) result.set(child, entry)
    }
    return result
  }

  function shadowsSeed(entries: Overlay, key: string) {
    if (!entries.has(key)) return seed.has(key)
    const entry = entries.get(key)
    return entry === null || entry!.shadow
  }

  function remove(entries: Overlay, key: string) {
    if (shadowsSeed(entries, key)) entries.set(key, null)
    else entries.delete(key)
  }

  function requireEntry(entries: Overlay, key: string, syscall: string, value: string) {
    const entry = get(entries, key, syscall, value)
    if (entry) return entry
    for (let parent = parentKey(key); parent; parent = parentKey(parent)) {
      const ancestor = get(entries, parent, syscall, value)
      if (ancestor && !isDir(ancestor)) throw error("ENOTDIR", syscall, value)
    }
    throw error("ENOENT", syscall, value)
  }

  function requireDir(entries: Overlay, key: string, syscall: string, value: string) {
    const entry = requireEntry(entries, key, syscall, value)
    if (!isDir(entry)) throw error("ENOTDIR", syscall, value)
    return entry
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

  function readBytes(entry: FileEntry, syscall: string, value: string) {
    if (entry.text !== undefined) {
      if (typeof TextEncoder !== "function")
        throw error("ENOTSUP", syscall, value, "TextEncoder is unavailable")
      encoder ??= new TextEncoder()
      return encoder.encode(entry.text)
    }
    if (entry.base64 !== undefined) return bytesFromString(atob(entry.base64))
    return bytesFromString(readSeed(entry.source, syscall, value))
  }

  function fileSize(entry: FileEntry, value: string) {
    if (entry.source === undefined) return readBytes(entry, "stat", value).length
    if (contents.has(entry.source)) return readSeed(entry.source, "stat", value).length
    const metadata = seed.get(entry.source) ?? entry
    if (!("size" in metadata)) {
      const xhr = request("HEAD", resourceURL(entry.source), "stat", value)
      if (absent(xhr)) throw error("ENOENT", "stat", value)
      if (!ok(xhr)) throw error("EIO", "stat", value, `HTTP ${xhr.status}`)
      metadata.size = contentLength(xhr)
    }
    if (metadata.size !== undefined) return metadata.size
    return readSeed(entry.source, "stat", value).length
  }

  function collectMove(
    entries: Overlay,
    key: string,
    entry: Entry,
    name: string,
    moves: Move[],
    value: string
  ) {
    moves.push([key, name, { ...entry, name }])
    if (isDir(entry)) {
      for (const [child, item] of children(entries, key, "rename", value)) {
        collectMove(entries, child, item, `${name}/${basename(item.name)}`, moves, value)
      }
    }
  }

  function readFileSync(value: string, options?: null | { encoding?: null }): Uint8Array
  function readFileSync(value: string, options: string | { encoding: string }): string
  function readFileSync(value: string, options?: EncodingOptions): string | Uint8Array
  function readFileSync(value: string, options?: EncodingOptions): string | Uint8Array {
    const key = locate(value, "read")
    const text = utf8(options)
    const entry = requireEntry(readOverlay(), key, "read", value)
    if (isDir(entry)) throw error("EISDIR", "read", value)
    if (text && entry.text !== undefined) return entry.text
    const bytes = readBytes(entry, "read", value)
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
      return !!get(readOverlay(), key, "exists", value)
    },
    statSync(value: string) {
      const key = locate(value, "stat")
      const entry = requireEntry(readOverlay(), key, "stat", value)
      return {
        isDirectory: () => isDir(entry),
        isFile: () => !isDir(entry),
        get size() {
          return isDir(entry) ? 0 : fileSize(entry, value)
        }
      }
    },
    readFileSync,
    writeFileSync(value: string, data: string | ArrayBufferView, options?: EncodingOptions) {
      const key = locate(value, "write")
      utf8(options)
      const entries = readOverlay(true)
      const previous = get(entries, key, "write", value)
      if (isDir(previous)) throw error("EISDIR", "write", value)
      requireDir(entries, parentKey(key), "write", value)
      const metadata: Metadata & { type: "file" } = { name: key, type: "file" }
      if (shadowsSeed(entries, key)) metadata.shadow = true
      let entry: FileEntry
      if (typeof data === "string")
        entry = { ...metadata, text: data.replace(/[\uD800-\uDFFF]/gu, "�") }
      else if (ArrayBuffer.isView(data)) entry = { ...metadata, base64: encodeBytes(data) }
      else throw new TypeError("Expected file contents to be a string or byte view")
      persist(new Map(entries).set(key, entry))
    },
    mkdirSync(value: string, options?: { recursive?: boolean } | null) {
      const key = locate(value, "mkdir")
      const entries = readOverlay(true)
      const previous = get(entries, key, "mkdir", value)
      const recursive = options?.recursive
      if (previous) {
        if (recursive && isDir(previous)) return
        throw error("EEXIST", "mkdir", value)
      }
      const next = new Map(entries)
      const pending = [key]
      let parent = parentKey(key)
      if (recursive) {
        while (!get(entries, parent, "mkdir", value)) {
          pending.push(parent)
          parent = parentKey(parent)
        }
      }
      requireDir(entries, parent, "mkdir", value)
      let first: string | undefined
      for (let i = pending.length - 1; i >= 0; i--) {
        const dir = pending[i]
        const entry: Directory = { name: dir, type: "directory" }
        if (shadowsSeed(entries, dir)) entry.shadow = true
        next.set(dir, entry)
        first ??= `${root}/${dir}`
      }
      persist(next)
      return recursive ? first : undefined
    },
    unlinkSync(value: string) {
      const key = locate(value, "unlink")
      const entries = readOverlay(true)
      const entry = requireEntry(entries, key, "unlink", value)
      if (isDir(entry)) throw error("EISDIR", "unlink", value)
      const next = new Map(entries)
      remove(next, key)
      persist(next)
    },
    rmdirSync(value: string) {
      const key = locate(value, "rmdir")
      if (!key) throw error("EBUSY", "rmdir", value)
      const entries = readOverlay(true)
      requireDir(entries, key, "rmdir", value)
      if (children(entries, key, "rmdir", value).size) throw error("ENOTEMPTY", "rmdir", value)
      const next = new Map(entries)
      remove(next, key)
      persist(next)
    },
    renameSync(from: string, to: string) {
      const source = locate(from, "rename")
      const target = locate(to, "rename")
      if (!source || !target) throw error("EBUSY", "rename", from)
      const entries = readOverlay(true)
      const entry = requireEntry(entries, source, "rename", from)
      if (source === target) return
      const destination = get(entries, target, "rename", to)
      if (destination) {
        if (isDir(destination) !== isDir(entry)) {
          throw error(isDir(destination) ? "EISDIR" : "ENOTDIR", "rename", to)
        }
        if (isDir(destination) && children(entries, target, "rename", to).size) {
          throw error("ENOTEMPTY", "rename", to)
        }
      }
      if (isDir(entry) && target.startsWith(`${source}/`)) throw error("EINVAL", "rename", to)
      requireDir(entries, parentKey(target), "rename", to)
      const moves: Move[] = []
      collectMove(entries, source, entry, target, moves, from)
      const next = new Map(entries)
      for (const [oldKey, newKey, item] of moves) {
        remove(next, oldKey)
        if (shadowsSeed(entries, newKey)) item.shadow = true
        else delete item.shadow
        next.set(newKey, item)
      }
      persist(next)
    }
  }
  return { fs, path, resolveAsset }
}
