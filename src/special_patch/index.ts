import type { Plugin } from "../engine.ts"
import { installBlacksmithPatch } from "./blacksmith.ts"

export function installMvSpecialPatches(plugins: readonly Plugin[]) {
  installBlacksmithPatch(plugins)
}
