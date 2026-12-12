---
title: Vite 8 配置全解：dev server、构建、环境变量、代理与分包
date: 2026-12-12 13:20:00
description: Vite 8 把 dev 预构建和生产构建统一到 Rolldown，JS 转换/压缩用 Oxc，CSS 压缩用 Lightning CSS；老的「esbuild 开发 + Rollup 构建」心智已经过时。这篇按 server、build、env、alias/assets、CSS、plugins、lib/多页/SSR 逐层拆配置，并用一个可复现小项目量出 base 路径、define/env、资源内联、codeSplitting 和 dev proxy 的实际结果。
categories:
  - 技术
tags:
  - Vite
  - 构建工具
cover: /img/2026/12/vite-config.jpg
---

> 这是 Vite 8 的配置向整理，不是「5 分钟上手」。Vite 8 在 2026-03 发布，最重要的变化是把开发期的依赖预构建和生产构建统一到 **Rolldown**，JS 转换/压缩换成 **Oxc**，CSS 压缩默认 **Lightning CSS**。所以「esbuild 管开发、Rollup 管构建」的旧说法已经不准了；配置里的 `rollupOptions` 也改名成了 `rolldownOptions`。
>
> 这篇按 `server`、`build`、环境变量、alias/静态资源、CSS、plugins、lib/多页/SSR 逐层拆，并附一个小项目的实测：dev/prod 两次构建、`base=/blog/` 的资源路径、`VITE_` 与 `define` 的注入、1024B 内联阈值、`codeSplitting.groups` 的 vendor 分包、`/api` dev proxy。完整脚本在 `labs/vite-config`。

## 1. 结论先行

| 配置层 | 关键选项 | 默认/注意 |
| --- | --- | --- |
| 开发服务器 | `server.host`、`port`、`strictPort`、`open`、`proxy`、`cors`、`hmr` | `localhost:5173`；`proxy` 只在 dev 生效 |
| 构建 | `build.outDir`、`assetsDir`、`target`、`sourcemap`、`minify`、`cssMinify` | `dist`、`assets`；`target: 'baseline-widely-available'`；`minify: 'oxc'`；`cssMinify: 'lightningcss'` |
| 底层打包 | `build.rolldownOptions` | Vite 8 改名；`rollupOptions` 是弃用别名 |
| 分包 | `output.codeSplitting.groups` | Vite 8 移除了 object 形式的 `manualChunks` |
| 环境变量 | `.env*`、`envPrefix`、`loadEnv` | 只有 `VITE_` 前缀会进客户端；secret 不要加前缀 |
| 路径 | `base`、`resolve.alias` | `base` 影响 HTML 里的资源 URL；alias 要和 tsconfig 同步 |
| 资源 | `public/` vs `src/assets`、`assetsInlineLimit` | `< 4096B` 默认内联；`public/` 原样拷贝 |
| CSS | `css.modules`、`css.preprocessorOptions`、`css.lightningcss` | 预处理器要自己装 `sass`/`less` |
| 插件 | `plugins`、`enforce`、`apply` | React 官方有 Babel 和 SWC 两版 |
| 产物形态 | `build.lib`、`rolldownOptions.input`、`build.ssr` | 库模式默认不做 CSS 拆分 |

一句话：**Vite 的配置不是一张大表，而是「开发服务器 / 生产构建 / 资源与 CSS / 插件」四块；Vite 8 的改动集中在底层 bundler 和少数选项改名。**

## 2. 最小项目与命令

```bash
npm create vite@latest my-app -- --template react-ts
cd my-app
npm install
npm run dev      # vite：开发服务器
npm run build    # vite build：生产构建
npm run preview  # vite preview：本地预览 dist
```

配置文件放在根目录，`vite.config.js` 或 `vite.config.ts` 都行（Vite 自己处理 TS，不需要 ts-node）：

```js
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
  },
  build: {
    sourcemap: true,
  },
});
```

需要按命令/模式分支时，传函数：

```js
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    define: {
      __BUILD_CHANNEL__: JSON.stringify(env.VITE_CHANNEL || 'dev'),
    },
    build: {
      sourcemap: command === 'serve',
    },
  };
});
```

常用 CLI 覆盖：`vite --host 0.0.0.0 --port 3000`、`vite build --mode staging`、`vite build --base=/repo/`、`vite --config vite.custom.js`、`vite --debug`。

## 3. 开发服务器：`server.*`

```js
export default defineConfig({
  server: {
    host: 'localhost',     // true / '0.0.0.0' 会暴露到局域网
    port: 5173,
    strictPort: true,      // 端口被占直接失败，而不是自动 +1
    open: true,            // 启动后打开浏览器
    cors: true,            // 谨慎：允许任意站点读你的源码
    headers: {
      'X-Dev-Server': 'vite',
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api/, ''),
      },
    },
  },
});
```

几个容易忽略的点：

- **`proxy` 只在 dev server 生效**。`vite build` 之后没有代理，生产要靠 Nginx、网关或 BFF；想本地预览也走代理，配 `preview.proxy`。
- **`host: true` 不是「更方便」**，它会把开发服务器暴露到局域网；默认 `localhost` 是有意的安全边界。需要手机调试时再开，并确认防火墙。
- **`strictPort: true`** 适合 CI 或固定联调地址；默认会自动换端口，前端代理/回调地址可能对不上。
- **`cors: true`** 会让任意网站请求你的 dev server，读取源码和接口；默认的正则限制是有意义的。
- **`server.fs.allow`** 用于 monorepo/符号链接：默认只允许项目根和 workspace 根，引用外部包被拦时再放开。
- **HMR 在反向代理后面**：可能需要 `server.hmr.clientPort` / `protocol` / `path`，否则 WebSocket 连错端口。

### 3.1 dev proxy 实测

mock 后端在 `127.0.0.1:8787`，Vite 配置把 `/api` 转发并去掉前缀：

```text
createServer + listen: 41ms
GET /api/hello?x=1 -> 200 {"url":"/hello?x=1","host":"127.0.0.1:8787"}
```

请求到达后端时是 `/hello?x=1`，`Host` 也变成了后端地址；这就是 `rewrite` + `changeOrigin` 的效果。

### 3.2 依赖预构建：`optimizeDeps`

开发服务器第一次启动时，Vite 会把 `node_modules` 里的依赖预构建成 ESM，减少请求数并处理 CJS。Vite 8 用 Rolldown 做这件事，`optimizeDeps.esbuildOptions` 已弃用，改用 `optimizeDeps.rolldownOptions`。

```js
export default defineConfig({
  optimizeDeps: {
    include: ['lodash-es', 'linked-ui'],
    exclude: ['some-esm-only-package'],
    // 改了 linked 依赖后强制重建预构建缓存
    force: true,
    rolldownOptions: {
      // 透传给 Rolldown 的依赖预构建选项
    },
  },
});
```

什么时候用：

- monorepo 里的 linked 包没有被自动扫描到 → `include`。
- 某个包已经是 ESM、预构建反而添乱 → `exclude`。
- 改了本地 linked 依赖但页面还是旧代码 → 命令行 `vite --force` 或临时 `force: true`。
- 重复 React 导致 hooks 报错 → 先 `resolve.dedupe: ['react', 'react-dom']`，再检查 `optimizeDeps.include`。

构建阶段不走 `optimizeDeps`，由 Rolldown 直接打包；预构建缓存放在 `node_modules/.vite`，可以用 `cacheDir` 改位置。

## 4. 构建：`build.*`

```js
export default defineConfig({
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'baseline-widely-available',
    sourcemap: false,
    minify: 'oxc',
    cssMinify: 'lightningcss',
    cssCodeSplit: true,
    emptyOutDir: true,
    chunkSizeWarningLimit: 500,
  },
});
```

| 选项 | 作用 | 什么时候改 |
| --- | --- | --- |
| `outDir` | 输出目录 | CI/多环境分开产物 |
| `assetsDir` | JS/CSS/图片在输出目录下的子目录 | 有静态托管路径约定时 |
| `target` | 最终 JS/CSS 的浏览器目标 | 要支持旧浏览器/固定内核 |
| `sourcemap` | 产物 source map | 需要线上排查时开；注意别公开到公网 |
| `minify` | JS 压缩器 | 默认 `oxc`；`terser`/`esbuild` 是兼容选项 |
| `cssMinify` | CSS 压缩器 | 默认 `lightningcss`；可切 `esbuild` |
| `cssCodeSplit` | 异步 chunk 的 CSS 是否拆分 | 想统一一个 CSS 文件时关 |
| `emptyOutDir` | 构建前清空 outDir | 默认在 root 内为 true；outDir 在外部时要显式开 |
| `chunkSizeWarningLimit` | chunk 体积警告阈值（kB） | 大 chunk 想调高阈值不等于优化 |

Vite 8 里：

- **`build.rollupOptions` 已弃用**，用 `build.rolldownOptions`；两者目前是别名。
- **`build.minify: 'esbuild'` 已弃用**，而且 Vite 不再直接依赖 esbuild，切回去要自己装。
- **`build.target` 默认 `baseline-widely-available`**（Chrome 111 / Edge 111 / Firefox 114 / Safari 16.4 这一代），不是「所有浏览器」。
- **CSS 压缩默认 Lightning CSS**，对嵌套、语法降级的支持比 esbuild 更完整。

### 4.1 顶层杂项与预览

| 选项 | 作用 | 默认 |
| --- | --- | --- |
| `root` | 项目根，HTML 和配置的相对基准 | `process.cwd()` |
| `base` | 公共基础路径 | `/` |
| `publicDir` | 原样拷贝的静态目录 | `public` |
| `cacheDir` | 预构建/缓存目录 | `node_modules/.vite` |
| `envDir` | `.env*` 所在目录 | `root` |
| `envPrefix` | 暴露给客户端的变量前缀 | `VITE_` |
| `logLevel` | `info`/`warn`/`error`/`silent` | `info` |
| `clearScreen` | 启动时清屏 | `true` |
| `preview.port` | `vite preview` 端口 | `4173` |
| `preview.proxy` | 预览服务器的代理 | 无 |
| `build.watch` | 构建监听（`vite build --watch`） | 无 |

`preview` 支持 `host`、`port`、`strictPort`、`https`、`proxy`、`cors`、`headers`、`open`，和 `server` 类似；它只负责把 `dist` 当静态站点服务，不做生产级缓存/TLS/限流。

## 5. 分包：Vite 8 用 `codeSplitting.groups`

老写法（Vite 8 不兼容 object）：

```js
// ❌ Vite 8: object 形式 manualChunks 会报错
build: {
  rollupOptions: {
    output: {
      manualChunks: {
        vendor: ['react', 'react-dom'],
      },
    },
  },
}
```

新写法：

```js
export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /[\\/]node_modules[\\/](react|react-dom)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor',
              test: /[\\/]node_modules[\\/]/,
              priority: 10,
            },
            {
              name: 'common',
              minShareCount: 2,
              minSize: 10000,
              priority: 5,
            },
          ],
        },
      },
    },
  },
});
```

- `test` 是模块路径的正则；`name` 是 chunk 名；`priority` 决定多个组命中时谁优先。
- `minSize` / `maxSize` / `minShareCount` 控制拆不拆、拆多大；`maxSize` 可以继续切超大 chunk。
- 手工分包会改变模块执行顺序，**有副作用的模块要谨慎**；Rolldown 提供 `strictExecutionOrder` 保序，但会增加体积。

实测：本地 `vendor/` 模块被拆成独立的 `assets/vendor-*.js`，入口是 `assets/index-*.js`：

```text
assets/index-Bh8DHeDM.js (1065 B)
assets/vendor-CCtl4QaE.js (37 B)
```

37B 是因为 demo 只 import 了一个常量，其余导出被 tree-shake 掉了；分包规则本身生效。

## 6. 环境变量与模式

Vite 用 `dotenv` 风格加载，优先级从低到高：

```text
.env
.env.local
.env.[mode]
.env.[mode].local
```

`vite` 默认 `mode=development`，`vite build` 默认 `mode=production`。`--mode staging` 会加载 `.env.staging`。

```bash
# .env
VITE_APP_NAME=Vite Lab Dev
VITE_CHANNEL=dev
SECRET_SHOULD_NOT_LEAK=top-secret
```

```js
// 客户端代码
console.log(import.meta.env.VITE_APP_NAME); // 注入
console.log(import.meta.env.MODE);          // development / production / staging
console.log(import.meta.env.DEV);           // boolean
console.log(import.meta.env.PROD);          // boolean
console.log(import.meta.env.BASE_URL);      // 对应 base
```

**只有 `envPrefix`（默认 `VITE_`）开头的变量会注入客户端。** 这是安全边界，不是命名建议：任何 `VITE_` 变量都会被打进 bundle，等于公开。数据库密码、私钥、服务端 token 不要加这个前缀。

在 `vite.config.js` 里读环境变量，要用 `loadEnv`：

```js
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // 这里可以读到没有 VITE_ 前缀的变量，但它们不会进客户端
  return {
    define: {
      __API_ORIGIN__: JSON.stringify(env.API_ORIGIN || ''),
    },
  };
});
```

`define` 是构建期文本替换，值必须 `JSON.stringify`；它适合编译期常量，不适合运行期配置。需要部署后改的配置，用 `/config.json` 或环境注入，不要重新构建。

实测：

- prod bundle 含 `Vite Lab Prod`、`` `prod` ``；
- dev bundle 含 `Vite Lab Dev`、`` `dev` ``；
- `SECRET_SHOULD_NOT_LEAK=top-secret` **没有出现在任何 bundle**。

## 7. alias、静态资源与 CSS

### 7.1 alias 要和 tsconfig 对齐

```js
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
});
```

```json
// tsconfig.json
{
  "compilerOptions": {
    "baseUrl": ".",
    "paths": {
      "@/*": ["src/*"]
    }
  }
}
```

Vite 不会自动读 `tsconfig.paths`；两边都要写，或者用插件同步。别名只在构建/解析层生效，不会改变 TypeScript 的类型解析。

### 7.2 `public/` 和 `src/assets/` 的区别

| 位置 | 处理 | 引用方式 |
| --- | --- | --- |
| `public/` | 原样拷贝到 dist 根，不哈希、不压缩 | `/robots.txt`、`/favicon.ico` |
| `src/assets/` | 参与构建，文件名带 hash，可内联 | `import img from './assets/a.png'` |

```jsx
import small from './assets/small.svg';
import big from './assets/big.svg';
import text from './data.txt?raw';
import url from './worker.js?url';

<img src={small} />
```

- `assetsInlineLimit` 默认 4096B；小于阈值的资源变成 base64/data URI，大于的落文件。
- `?url` 显式要 URL；`?raw` 要字符串；`?inline` 强制内联；`?worker` / `?worker&inline` 用于 Worker。
- `new URL('./x.png', import.meta.url)` 适合动态路径，构建器能静态分析。
- `public/` 的文件不会经过 hash，缓存策略要自己管；需要长期缓存的首选 `src/assets`。

### 7.3 CSS Modules、预处理器、Tailwind

```js
export default defineConfig({
  css: {
    modules: {
      localsConvention: 'camelCaseOnly',
      generateScopedName: '[name]__[local]___[hash:base64:5]',
    },
    preprocessorOptions: {
      scss: {
        additionalData: '@use "@/styles/variables.scss" as *;',
      },
    },
    lightningcss: {
      targets: { chrome: 111 },
    },
  },
});
```

- CSS Modules 用 `*.module.css`，类名默认局部作用域；`localsConvention` 控制 `styles.fooBar` 的映射。
- Sass/Less/Stylus 要先装对应依赖（`sass`、`less`、`stylus`），Vite 只负责调用。
- PostCSS 配置存在时自动生效；Tailwind v4 用 `@tailwindcss/vite` 插件。
- Vite 8 CSS 压缩默认 Lightning CSS；`build.cssMinify` 可切 `esbuild`，但需要自己装 esbuild。

## 8. 插件

```js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
});
```

- **`@vitejs/plugin-react`**：Babel 转换 + Fast Refresh，插件生态最全。
- **`@vitejs/plugin-react-swc`**：SWC 转换，冷启动更快，但 Babel 插件生态少。
- **`@vitejs/plugin-legacy`**：给旧浏览器补丁和 polyfill；Vite 8 的 plugin-legacy 不再支持 ES5 目标。
- **PWA / 压缩 / 可视化**：按需加，不要默认全装。

插件可以控制生效阶段：

```js
function myPlugin() {
  return {
    name: 'my-plugin',
    enforce: 'pre',        // 'pre' | 'post'
    apply: 'build',        // 'serve' | 'build' | 函数
    config(config, env) {
      // 改 Vite 配置
    },
    transform(code, id) {
      // 转换模块
      return null;
    },
    handleHotUpdate(ctx) {
      // 自定义 HMR
    },
  };
}
```

## 9. 库模式、多页、SSR、Worker

### 9.1 库模式

```js
export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.js',
      name: 'MyLib',
      formats: ['es', 'umd'],
      fileName: format => `my-lib.${format}.js`,
    },
    rolldownOptions: {
      external: ['react', 'react-dom'],
    },
  },
});
```

库模式默认不做 CSS 代码拆分，`assetsInlineLimit` 也会被忽略（资源总是内联）。React 这类 peer dependency 要放 `external`，否则会把整个 React 打进你的库。

### 9.2 多页应用

```js
import path from 'node:path';

export default defineConfig({
  input: {
    main: path.resolve(import.meta.dirname, 'index.html'),
    about: path.resolve(import.meta.dirname, 'about.html'),
  },
});
```

每个 HTML 都是入口；导航到 `/about.html` 时由静态服务器直接返回。Vite 8 推荐用顶层 `input`，因为它同时作为 dev 和 build 的默认入口；`build.rolldownOptions.input` 仍然可用，并且会覆盖顶层值（只影响 build）。

### 9.3 SSR 与 Worker

```js
export default defineConfig({
  build: {
    ssr: 'src/entry-server.js',
  },
  ssr: {
    noExternal: ['some-esm-only-package'],
  },
});
```

Worker 用 URL 形式让 Vite 识别：

```js
const worker = new Worker(
  new URL('./worker.js', import.meta.url),
  { type: 'module' },
);
```

## 10. 四套常用配置

### 10.1 React SPA

```js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    open: true,
  },
  build: {
    sourcemap: true,
  },
});
```

### 10.2 GitHub Pages / 子路径

```js
export default defineConfig({
  base: '/my-repo/',
});
```

`base` 会同时影响 HTML 里的 `<script src>`、CSS 里的资源 URL 和 `import.meta.env.BASE_URL`。用户站点（`username.github.io`）用 `/`；项目站点用 `/<repo>/`。如果部署到 CDN 子目录，也可以用相对路径 `base: './'`，但前端路由要相应调整。

### 10.3 开发代理 + 预览代理

```js
const proxy = {
  '/api': {
    target: 'http://127.0.0.1:8080',
    changeOrigin: true,
  },
};

export default defineConfig({
  server: { proxy },
  preview: { proxy },
});
```

### 10.4 库

```js
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.js',
      formats: ['es', 'cjs'],
      fileName: format => `index.${format}.js`,
    },
    rolldownOptions: {
      external: ['react'],
    },
  },
});
```

## 11. 常见坑

1. **`base` 配错**：构建成功但页面白屏，资源全是 404；先看 dist/index.html 的 `src` 前缀。
2. **以为 proxy 会跟到生产**：`server.proxy` 只服务 dev；生产要 Nginx/网关，或 `preview.proxy` 本地验证。
3. **把 secret 写成 `VITE_`**：它会被打进 bundle；任何客户端变量都当公开信息。
4. **`host: true` + 公网 IP**：开发服务器可能被扫描；默认 `localhost` 是有意的。
5. **alias 只配了 Vite**：TS 编辑器报错或运行时解析不一致；`resolve.alias` 和 `tsconfig.paths` 同步。
6. **monorepo 里 React 重复**：`resolve.dedupe: ['react', 'react-dom']`，否则 hooks 报「Invalid hook call」。
7. **`public/` 当长期缓存**：文件名不 hash，更新后客户端可能拿到旧文件；需要缓存策略或改用 `src/assets`。
8. **还在写 object `manualChunks`**：Vite 8 直接报类型错误；换 `codeSplitting.groups`。
9. **`build.rollupOptions`**：能用但已弃用；新配置写 `rolldownOptions`。
10. **`vite preview` 当生产服务器**：它只做静态预览，不做压缩、缓存、TLS、限流。
11. **HMR 反代连不上**：检查 WebSocket 端口/协议，必要时配 `server.hmr.clientPort`。
12. **`import.meta.env` 在 config 里读不到**：配置文件运行在 Node，不在客户端；用 `loadEnv`。

## 12. 实测：小项目上的配置效果

环境：Node.js 26.14.0、Vite 8.4.2、WSL2 16 逻辑核。项目只有一个入口、一个 CSS、两个 SVG、一个本地 vendor 模块；数字是单次构建，不含 `npm install`，**不能当框架性能基准**。

```text
== 构建耗时（单次，含配置加载）==
dev mode:  134ms
prod mode: 54ms
base=/blog/: 49ms

== dist-prod 文件 ==
  1841  assets/big-ZI8-APGQ.svg
  1065  assets/index-Bh8DHeDM.js
    67  assets/index-CMWXg3LD.css
    37  assets/vendor-CCtl4QaE.js
   479  index.html
    31  robots.txt

== define / env ==
prod bundle 含 VITE_APP_NAME: true
prod bundle 含 __BUILD_CHANNEL__=prod: true
dev bundle 含 VITE_APP_NAME: true
dev bundle 含 __BUILD_CHANNEL__=dev: true
secret 出现在 bundle: false

== base=/blog/ ==
/blog/assets/index-B-Yq0JGJ.js
/blog/assets/vendor-CCtl4QaE.js
/blog/assets/index-CMWXg3LD.css

== 资源内联（assetsInlineLimit=1024）==
small.svg 作为文件输出: false
big.svg 作为文件输出: true
index JS 里 small.svg 是 data URI: true

== dev server + proxy ==
createServer + listen: 41ms
GET /api/hello?x=1 -> 200 {"url":"/hello?x=1","host":"127.0.0.1:8787"}
```

几个结论：

- `base` 只改 HTML/资源 URL，不改源码里的业务逻辑；实测 `/blog/assets/...`。
- `VITE_` 变量和 `define` 都进了 bundle；没有前缀的 secret 没有。
- 小于 1024B 的 SVG 被内联，大的落成独立文件；阈值可调。
- vendor 模块被 `codeSplitting.groups` 拆成独立 chunk。
- dev proxy 的 `rewrite` 把 `/api/hello` 变成 `/hello`，`changeOrigin` 改了 Host。

Vite 8 官方在发布博客里给的迁移案例是大幅构建提速（例如 Linear 46s → 6s），但小项目量不出这个差异；本项目 50ms 级别的数字只能说明 Rolldown 的冷启动确实轻。

## 13. checklist

1. `base` 是否匹配部署路径？看 dist/index.html 的资源前缀。
2. `server.proxy` 是否只在 dev？生产/预览是否另有代理。
3. `VITE_` 变量是否都能公开？secret 有没有误加前缀。
4. `resolve.alias` 是否和 `tsconfig.paths` 一致。
5. 资源放 `public/` 还是 `src/assets/`？是否需要 hash/内联。
6. `build.target` 是否覆盖目标浏览器；别默认「所有浏览器」。
7. 分包是否用 `codeSplitting.groups`；有没有还在写 object `manualChunks`。
8. `build.rollupOptions` 是否该换成 `rolldownOptions`。
9. HMR 在反向代理/容器里是否连对端口。
10. `vite preview` 只用于本地验收，不是生产服务器。

## 14. 参考

- Vite 官方文档：[Config](https://vite.dev/config/)、[Server Options](https://vite.dev/config/server-options)、[Build Options](https://vite.dev/config/build-options)
- Vite 8 发布博客：[Announcing Vite 8](https://vite.dev/blog/announcing-vite8)
- Vite 8 迁移指南：[Migration from v7](https://vite.dev/guide/migration)
- Rolldown：[codeSplitting](https://rolldown.rs/reference/OutputOptions.codeSplitting)
- 实验代码与原始输出：[labs/vite-config](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/vite-config)
- 本站：[React 入门 01：生态全景](/2026/12/react-basics-01/)
