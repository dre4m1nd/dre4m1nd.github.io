# tanstack-router-lab

「React 入门 08：TanStack Router——文件即路由，类型一路推到底」的可复现实验。
配套文章：[React 入门 08](/2026/12/tanstack-router/)。

用 @tanstack/react-router 1.171.0 + @tanstack/router-plugin 1.170.1 + Vite 8.4.3 + Zod 4.6.7 + TypeScript 7.0.2 + jsdom 31.3.0 验证：

| 实验 | 看什么 |
| --- | --- |
| 文件路由生成 | `src/routes` 下 6 个文件生成 5 条路由 + 1 个根路由，产出 `src/routeTree.gen.ts`（4122 字节） |
| 类型检查（合法） | `tsc --noEmit` 0 错误：`Link to` / params / search / `getRouteApi` 推断正确 |
| 类型检查（非法） | 5 类故意的错误被 tsc 逐条报出：错路径、缺 params、params 类型错、search 类型错、读不存在的 params 字段 |
| 嵌套路由与 loader | 父子 loader 各 60ms 并行，首次进 `/posts/42` 耗时 86ms（串行约 120ms）；第二次进 `/posts/43` 耗时 64ms，父 loader 未重跑，父/根布局 DOM 复用 |
| search 校验 | `?page=abc&sort=hot` 经 Zod `.catch` 回退成 `page=1, sort=newest` |
| 404 与 splat | `/missing` 进 `notFoundComponent`；`/files/docs/readme.txt` 命中 `_splat` |
| 自动代码分割 | `autoCodeSplitting: true`：6 个 JS 文件（入口 356.6 KB + 5 个 0.2–0.5 KB 路由 chunk）；关闭时 1 个文件 355.2 KB |

## 运行

```bash
npm install
npm test
```

`npm test` 依次执行：`vite build`（生成 routeTree）→ `tsc --noEmit`（合法样本）→ `tsc -p experiments/tsconfig.type-errors.json`（预期报错）→ `tsx experiments/runtime.tsx`（jsdom 运行时）→ 关闭自动分割再构建一次对比分包。

单独重建路由树：

```bash
npm run build
```

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- @tanstack/react-router 1.171.0
- @tanstack/router-plugin 1.170.1
- vite 8.4.3
- zod 4.6.7
- typescript 7.0.2
- jsdom 31.3.0

## 说明

- `src/routeTree.gen.ts` 由 `@tanstack/router-plugin` 在 vite build 时生成，不手改。
- `experiments/runtime.tsx` 经 tsx 在 Node 里跑，必须带 `NODE_ENV=test`：Node 条件下 `@tanstack/router-core/isServer` 会解析到服务端构建（`isServer = true`），跳过客户端的 Transitioner 导致 `RouterProvider` 崩溃；`NODE_ENV=test` 时回退到 `typeof document === 'undefined'` 判断，配合 jsdom 走客户端分支。
- `experiments/type-errors.tsx` 是刻意的错误样本，不在主 `tsconfig.json` 的检查范围里，单独用 `experiments/tsconfig.type-errors.json` 跑。

## 原始输出

`logs/run.txt` 是 `node experiments/run-all.mjs` 的完整输出。
