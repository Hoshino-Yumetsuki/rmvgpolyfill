export const gameRoot = "/game"

export function slashes(value: string) {
  if (typeof value !== "string") throw new TypeError("Path must be a string")
  return value.replace(/\\/g, "/")
}

export function createPath(root: string) {
  function normalize(value: string) {
    const input = slashes(value)
    const absolute = input.startsWith("/")
    const parts: string[] = []
    for (const part of input.split("/")) {
      if (!part || part === ".") continue
      if (part !== "..") parts.push(part)
      else if (parts.length && parts.at(-1) !== "..") parts.pop()
      else if (!absolute) parts.push(part)
    }
    const body = parts.join("/")
    if (!body && absolute) return "/"
    return (absolute ? "/" : "") + (body || ".") + (input.endsWith("/") ? "/" : "")
  }

  function resolve(...values: string[]) {
    let result = ""
    for (let i = values.length - 1; i >= -1; i--) {
      const part = i < 0 ? root : slashes(values[i])
      if (!part) continue
      result = result ? `${part}/${result}` : part
      if (part.startsWith("/")) break
    }
    return normalize(result).replace(/\/$/, "") || "/"
  }

  function basename(value: string, suffix = "") {
    const input = slashes(value).replace(/\/+$/, "")
    const name = input.slice(input.lastIndexOf("/") + 1)
    return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name
  }

  const methods = {
    sep: "/",
    delimiter: ":",
    normalize,
    resolve,
    basename,
    join: (...values: string[]) => normalize(values.map(slashes).filter(Boolean).join("/")),
    dirname(value: string) {
      const raw = slashes(value)
      const input = raw.replace(/\/+$/, "")
      const index = input.lastIndexOf("/")
      if (index < 0) return raw.startsWith("/") ? "/" : "."
      if (index === 0) return "/"
      return input.startsWith("//") && index === 1 ? "//" : input.slice(0, index)
    },
    extname(value: string) {
      const name = basename(value)
      const dot = name.lastIndexOf(".")
      return dot > 0 && name !== ".." ? name.slice(dot) : ""
    },
    isAbsolute: (value: string) => slashes(value).startsWith("/")
  }
  type PosixPath = typeof methods & { posix: PosixPath }
  const path = methods as PosixPath
  path.posix = path
  return path
}
