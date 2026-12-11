# rmvgpolyfill

让依赖部分 Node.js / NW.js 接口的 RPG Maker MV、MZ 游戏在浏览器标签页中运行。原生 NW.js 和暴露 `process.versions.electron` 的 Electron 页面会跳过安装。

## 在游戏中使用

运行 `yarn build`，将 **`dist/rmvgpolyfill.js`** 复制到游戏的 `js/` 目录。在游戏的 `index.html` 中，把它作为普通脚本放在所有引擎和插件脚本之前。不要添加 `type="module"`、`async` 或 `defer`。

```html
<script src="js/rmvgpolyfill.js"></script>
```

使用 HTTP(S) 访问游戏，不支持 `file://`。资源路径相对于游戏页面。`require("fs")` 仅支持检查和读取打包资源，不提供写文件接口，也不读取预置存档。对于 MV，`data-audio="ogg"` 会在浏览器支持时选择 Ogg。

存档使用游戏引擎自己的浏览器后端：MV 使用 Web Storage，MZ 使用 localForage。存档键由游戏和插件决定；在同一源部署多个使用默认 MV 存档键的游戏时，请使用不同源以免相互覆盖。MV 插件直接调用 `localFileExists` 时也会检查同一份浏览器存档。旧版 polyfill 的 `rmgvm:fs:*` 数据不会被迁移、读取或删除，`data-id` 不再决定存档位置。依赖 Node `fs` 直接写文件而不经过引擎的插件不在支持范围内。

《苍色之光与魔剑锻造师》在浏览器中仍使用游戏自带的存档和预览格式。适配仅在启用该游戏的 `AS_Setting` 和 `AS_MeunTitle` 插件时生效：启动时加载必需的 Live2D 模型，战斗动画和音效按需加载；读档按游戏编号和标题校验，F5 刷新当前标签页。出错时仍尝试游戏的紧急存档；桌面 `error.log` 无法写入，原始错误可在浏览器控制台查看。

## 开发与验证

使用 Node.js 22.18+（22.x）、24.11+（24.x）或 26+，以及 `package.json` 中指定的 Yarn 4 版本。

```sh
yarn install --immutable
yarn dev           # 监听 src 的变化并重建 dist/rmvgpolyfill.js
yarn build         # 构建无需运行时依赖的浏览器脚本
yarn typecheck     # 严格检查源码、构建配置和测试的类型
yarn lint          # Oxlint
yarn format:check  # 检查格式；yarn format 可自动格式化
yarn test          # 先构建，再用 Vitest 在隔离的页面上下文中执行交付脚本
```

`src/index.ts` 是启动入口；`src/` 中分别实现只读资源访问、宿主接口和 MV/MZ 引擎钩子。单款游戏的识别条件和适配代码放在 `src/special_patch/`，每款游戏一个文件。新增 MV 游戏适配时，在该目录的 `index.ts` 中接入即可，无需修改通用引擎钩子。

`tests/` 验证游戏能观察到的行为，包括存档后端选择、插件模块加载、窗口事件和 MV 脚本的执行顺序。
