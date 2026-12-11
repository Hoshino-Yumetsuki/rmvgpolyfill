import { unsupported } from "./events.ts"
import { gameRoot as root } from "./path.ts"
import type { GameRuntime } from "./runtime.ts"

const extensions = ["", ".js", ".json", ".cjs", ".node"]

interface MainModule {
  filename: string
  require: Require
}

interface Require {
  (id: string): unknown
  resolve(id: string): string
  cache: Record<string, CommonModule | undefined>
  main?: MainModule
}

interface CommonModule {
  id: string
  filename: string
  exports: unknown
  loaded: boolean
  require: Require
}

type ModuleBody = (
  this: unknown,
  exports: unknown,
  require: Require,
  module: CommonModule,
  filename: string,
  dirname: string
) => void

export function createMainModule(vm: GameRuntime, builtins: ReadonlyMap<string, unknown>) {
  const { fs, path, resolveAsset } = vm
  const moduleCache: Require["cache"] = Object.create(null)

  function catalogFile(filename: string) {
    const normalized = path.normalize(filename)
    if (!normalized.startsWith(`${root}/`)) return null
    const relative = resolveAsset(normalized.slice(root.length + 1))
    return relative === null ? null : `${root}/${relative}`
  }

  function asFile(filename: string) {
    if (/(?:\/|\/\.{1,2})$/.test(filename)) return null
    for (const extension of extensions) {
      const file = catalogFile(filename + extension)
      if (file) return file
    }
    return null
  }

  function asIndex(dirname: string) {
    return asFile(`${dirname}/index`)
  }

  function asFileOrDirectory(filename: string) {
    const file = asFile(filename)
    if (file) return file
    const manifest = catalogFile(`${filename}/package.json`)
    if (manifest) {
      const { main } = loadFile(manifest) as { main?: unknown }
      if (typeof main === "string" && main) {
        const target = `${filename}/${main}`
        const resolved = asFile(target) ?? asIndex(target)
        if (resolved) return resolved
      }
    }
    return asIndex(filename)
  }

  function resolveModule(id: string, from: string) {
    if (typeof id !== "string" || !id)
      throw new TypeError("require() expects a nonempty module specifier")
    const builtin = id.startsWith("node:") ? id.slice(5) : id
    if (builtins.has(builtin)) return builtin
    if (id.startsWith("node:")) throw unsupported(`Node module '${id}'`)
    const specifier = id.replaceAll("\\", "/")
    let dir = path.dirname(from)
    if (specifier.startsWith("/") || /^(?:\.{1,2})(?:\/|$)/.test(specifier)) {
      const file = asFileOrDirectory(specifier.startsWith("/") ? specifier : `${dir}/${specifier}`)
      if (file) return file
    } else if (!/[:\0]|(?:^|\/)\.{1,2}(?:\/|$)/.test(specifier)) {
      for (;;) {
        if (!dir.endsWith("/node_modules")) {
          const file = asFileOrDirectory(`${dir}/node_modules/${specifier}`)
          if (file) return file
        }
        if (dir === root) break
        dir = path.dirname(dir)
      }
    }
    throw Object.assign(
      new Error(
        `RMGVM: Cannot find module '${id}' from '${from}'; only browser shims and bundled CommonJS files are available`
      ),
      { code: "MODULE_NOT_FOUND" }
    )
  }

  function makeRequire(from: string): Require {
    function require(id: string) {
      const file = resolveModule(id, from)
      return builtins.has(file) ? builtins.get(file) : loadFile(file)
    }
    require.resolve = (id: string) => resolveModule(id, from)
    require.cache = moduleCache
    return require
  }

  function loadFile(filename: string): unknown {
    const cached = moduleCache[filename]
    if (cached) return cached.exports
    const extension = path.extname(filename).toLowerCase()
    if (extension && extension !== ".js" && extension !== ".cjs" && extension !== ".json") {
      throw unsupported(`Module '${filename}'`, "is not a CommonJS JavaScript or JSON file")
    }
    const module: CommonModule = {
      id: filename,
      filename,
      exports: {},
      loaded: false,
      require: makeRequire(filename)
    }
    module.require.main = mainModule
    moduleCache[filename] = module
    try {
      const source = fs.readFileSync(filename, "utf8").replace(/^\u{FEFF}/u, "")
      if (extension === ".json") {
        module.exports = JSON.parse(source)
      } else {
        // oxlint-disable-next-line typescript/no-implied-eval -- Only required game scripts run in a CommonJS wrapper.
        const execute = new Function(
          "exports",
          "require",
          "module",
          "__filename",
          "__dirname",
          `${source.replace(/^#![^\r\n]*/, "")}\n//# sourceURL=rmgvm:${encodeURI(filename)}`
        ) as ModuleBody
        execute.call(
          module.exports,
          module.exports,
          module.require,
          module,
          filename,
          path.dirname(filename)
        )
      }
      module.loaded = true
      return module.exports
    } catch (error) {
      delete moduleCache[filename]
      throw error
    }
  }

  const filename = `${root}/${vm.entry}`
  // The classic page's require has no command-line entry point.
  const mainModule: MainModule = { filename, require: makeRequire(filename) }
  return mainModule
}
