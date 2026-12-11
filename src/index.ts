import { installHost } from "./host.ts"
import { installEngineHooks } from "./engine.ts"
import { createRuntime, type GameRuntime } from "./runtime.ts"

const pageGlobals = globalThis as {
  process?: { versions?: Record<string, string | undefined> }
  RMGVM?: GameRuntime
}
const versions = pageGlobals.process?.versions
if (!versions?.nw && !versions?.["node-webkit"] && !versions?.electron && !pageGlobals.RMGVM?.fs) {
  const vm = createRuntime(new URL(location.href), document.currentScript?.dataset ?? {})
  pageGlobals.RMGVM = vm
  installHost(vm)
  installEngineHooks(vm.audio)
}
