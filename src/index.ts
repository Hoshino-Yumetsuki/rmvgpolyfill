import { installHost } from "./host.ts"
import { installMV } from "./mv.ts"
import { createRuntime, type GameRuntime } from "./runtime.ts"

const pageGlobals = globalThis as {
  process?: { versions?: Record<string, string | undefined> }
  RMGVM?: GameRuntime
}
const versions = pageGlobals.process?.versions
if (!versions?.nw && !versions?.["node-webkit"] && !pageGlobals.RMGVM?.fs) {
  const vm = createRuntime(new URL(location.href), document.currentScript?.dataset ?? {})
  pageGlobals.RMGVM = vm
  installHost(vm)
  installMV(vm.audio)
}
