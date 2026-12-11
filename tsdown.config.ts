import { defineConfig } from "tsdown"

export default defineConfig({
  entry: { rmvgpolyfill: "src/index.ts" },
  outDir: "dist",
  platform: "browser",
  target: "es2022",
  format: "iife",
  outputOptions: { entryFileNames: "[name].js" },
  clean: true,
  dts: false,
  minify: true
})
