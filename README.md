# rmvgpolyfill

让依赖部分 Node.js / NW.js 接口的 RPG Maker MV、MZ 游戏在浏览器标签页中运行。原生 NW.js 环境会跳过安装。

## 在游戏中使用

运行 `yarn build`，将 **`dist/rmvgpolyfill.js`** 复制到游戏的 `js/` 目录。在游戏的 `index.html` 中，把它作为普通脚本放在所有引擎和插件脚本之前。不要添加 `type="module"`、`async` 或 `defer`。

```html
<script src="js/rmvgpolyfill.js"></script>
```

使用 HTTP(S) 访问游戏，不支持 `file://`。资源路径相对于**游戏页面**，不是相对于 polyfill。存档写入该源的浏览器本地存储，不改动服务器上的游戏文件。默认按页面目录区分存档；如果部署路径会变，可以在脚本标签上设置固定的 `data-id`。对于 MV，`data-audio="ogg"` 会在浏览器支持时选择 Ogg。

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

`src/index.ts` 是启动入口；`src/` 中分别实现虚拟文件系统、宿主接口和 MV 加载钩子。`tests/` 验证游戏能观察到的行为，包括跨页面的存档读写、插件模块加载、窗口事件和 MV 脚本的执行顺序。
