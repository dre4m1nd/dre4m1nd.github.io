---
title: React 入门 08：TanStack Router——文件即路由，类型一路推到底
date: 2026-12-15 13:57:44
description: TanStack Router 把类型安全做进路由器本身：src/routes 的文件名决定路由树，生成 routeTree.gen.ts，再通过 createFileRoute 与全局 Register 把路径、params、search 校验和 loader 数据推到 Link 和 hook。React Router 的 route module 类型提示只属于 Framework mode，本文只简要说明为什么换；主体用 @tanstack/react-router 1.171.0 + Zod 4.6.7 + Vite 8.4.3 + jsdom 实测文件路由命名约定、类型错误拦截（5 类错误 vs 合法样本 0 错误）、父子 loader 并行（86ms 对比串行约 120ms）、自动代码分割（6 个 JS 文件对比 1 个）。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - TanStack Router
  - TypeScript
cover: /img/2026/12/tanstack-router.jpg
---

> 这是「React 入门」专栏的第 8 篇，上一篇是 [路由、嵌套路由、loader 与 hydrate](/2026/12/react-basics-06/)。
>
> 换 TanStack Router 的理由一句话：React Router 的 route module 类型提示只属于 Framework mode（官方 Type Safety 页标注 `[MODES: framework]`，靠 `react-router typegen` 生成 `+types/*.d.ts`）；想保留 Data mode 那样自己拼路由、自己选构建工具，就没有路由级的生成类型。TanStack Router 的答案是**文件即路由**：`src/routes` 的文件名决定路由树，生成 `routeTree.gen.ts`，再通过 `createFileRoute` 和全局 `Register` 把路径、params、search、loader 数据一路推到 `Link` 和 hook。
>
> 用 React 19.3.1 + @tanstack/react-router 1.171.0 + @tanstack/router-plugin 1.170.1 + Zod 4.6.7 + Vite 8.4.3 + jsdom 31.3.0 + TypeScript 7.0.2 实测：6 个路由文件生成 5 条路由；5 类故意的类型错误被 tsc 逐条报出、合法样本 0 错误；父子 loader 各 60ms 并行，首次导航 86ms（串行约 120ms），第二次导航 64ms 且父 loader 未重跑；`autoCodeSplitting` 把构建产物从 1 个 JS 文件拆成 6 个（入口 356.6 KB + 5 个 0.2–0.5 KB 路由 chunk）。

## 1. 结论先行

先看三种组合的边界：

| 维度 | React Router Data mode | React Router Framework mode | TanStack Router（文件路由） |
| --- | --- | --- | --- |
| 路由定义 | 代码里的路由对象 | `app/routes.ts` + 路由模块 | `src/routes` 文件树（也支持代码路由） |
| 类型来源 | 自己写泛型 | `react-router typegen` 生成 `+types/*.d.ts` | `routeTree.gen.ts` 的 `FileRoutesByPath` + `Register` |
| 路径 / params 编译期校验 | 无 | 有，但只在路由模块内 | 有，`Link to`、params、hooks 都吃 |
| search 校验 | 手写 | 路由模块里手写 / loader | `validateSearch` 直接接 Zod / Valibot |
| 构建约束 | 自由 | 需要 `@react-router/dev` Vite 插件与约定目录 | Vite / Webpack / Rspack / Esbuild 插件或 CLI |
| 文件即路由 | 否 | 否（用 `routes.ts` 配置） | 默认推荐方式 |

三条判断：

1. **React Router 的类型安全是 Framework mode 的功能，不是路由器核心能力。** 不切到 Framework mode，就没有 route module 级别的生成类型；这也是从 React Router 换过来的直接原因。
2. **TanStack Router 把类型挂在「路由树」上。** 文件结构 → 生成 `routeTree.gen.ts` → 类型沿路由树流到 `Link`、`useParams`、`useSearch`、`useLoaderData`；类型不是额外手写的一层，而是路由结构的副产物。
3. **文件即路由的收益不只是少写配置。** 路由路径变成编译期字面量，路径、params、search 校验、loader 数据才能串成一条类型链；代价是生成物 `routeTree.gen.ts` 要纳入工作流，文件名约定要遵守。

## 2. 为什么换：React Router 的类型提示绑在 Framework mode

React Router 官方 Type Safety 文档页首标着 `[MODES: framework]`：typegen 执行 `app/routes.ts`，在 `.react-router/types/` 下为每个路由生成 `+types/<路由文件>.d.ts`，路由模块再通过 `import type { Route } from './+types/product'` 拿到 `Route.LoaderArgs`、`Route.ComponentProps` 这些按路由生成的类型。

Declarative 和 Data 两种模式没有这一步：路由对象直接写在代码里，`useParams()` 返回的是通用 `Params<string>`（值是 `string | undefined`），`Link` 和 `navigate` 的 `to` 接受普通字符串——路径拼错、动态段缺参数、search 写错类型，都能一路通过 TypeScript 编译。React Router 的取舍是：想要类型提示，就得接受 Framework mode 的 Vite 插件、`routes.ts`、路由模块目录和构建链；想保留 Data mode 的自主拼装，就没有路由级生成类型。

TanStack Router 选了另一条路：类型来自路由树本身，构建工具可以自选（Vite、Webpack、Rspack、Esbuild 有插件，也有 CLI），文件路由是官方推荐的默认方式。下面重点讲它怎么用、类型怎么流、运行时怎么跑。

## 3. 基础：文件即路由的最小应用

### 3.1. 安装与 Vite 插件

```bash
npm install @tanstack/react-router
npm install -D @tanstack/router-plugin
```

实验用的版本是 `@tanstack/react-router` 1.171.0、`@tanstack/router-plugin` 1.170.1、`react` 19.3.1、`vite` 8.4.3、`zod` 4.6.7、`typescript` 7.0.2。

```ts
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackRouter } from '@tanstack/router-plugin/vite'

// 作用：AUTO_SPLIT=0 时关掉自动代码分割，用于对比分包结果
const autoCodeSplitting = process.env.AUTO_SPLIT !== '0'

export default defineConfig({
  plugins: [
    // 作用：TanStack Router 插件要在 react() 之前，负责生成 routeTree.gen.ts
    tanstackRouter({ target: 'react', autoCodeSplitting }),
    react(),
  ],
})
```

插件顺序是常见坑：`tanstackRouter(...)` 必须放在 `react()` 前面。

### 3.2. 六个路由文件 → 五条路由

```text
src/
  main.tsx
  routeTree.gen.ts        # 生成物，不手改
  routes/
    __root.tsx            # 根布局 + 404（没有路径）
    index.tsx             # /
    posts.tsx             # /posts 布局 + validateSearch + loader
    posts.index.tsx       # /posts 默认页
    posts.$postId.tsx     # /posts/$postId 详情
    files.$.tsx           # /files/$ splat
```

| 文件 | 生成的路由 id | 示例 URL | 作用 |
| --- | --- | --- | --- |
| `__root.tsx` | `__root__` | 所有页面 | 根布局、`notFoundComponent` |
| `index.tsx` | `/` | `/` | 首页 |
| `posts.tsx` | `/posts` | `/posts` | 布局路由，带 `validateSearch` 和父 loader |
| `posts.index.tsx` | `/posts/` | `/posts` | 布局里的默认子页（注意 id 带尾斜杠） |
| `posts.$postId.tsx` | `/posts/$postId` | `/posts/42` | 动态段 `$postId` |
| `files.$.tsx` | `/files/$` | `/files/docs/readme.txt` | splat 兜底，参数名 `_splat` |

### 3.3. 路由文件怎么写

根路由用 `createRootRoute`，它没有路径：

```tsx
import { Link, Outlet, createRootRoute } from '@tanstack/react-router'

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFound,
})

function RootLayout() {
  return (
    <div id="root-layout">
      <nav>
        <Link to="/" data-testid="nav-home">Home</Link>
        <Link to="/posts" search={{ page: 1, sort: 'newest' }} data-testid="nav-posts">Posts</Link>
      </nav>
      <Outlet />
    </div>
  )
}

function NotFound() {
  return <p id="not-found">Not Found</p>
}
```

子路由用 `createFileRoute`，参数就是生成后的路由路径：

```tsx
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/posts/$postId')({
  loader: async ({ params }) => {
    const start = performance.now()
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 60)
    await promise
    return { id: params.postId, title: `Post ${params.postId}`, ms: Math.round(performance.now() - start) }
  },
  component: PostDetail,
})

function PostDetail() {
  const data = Route.useLoaderData()
  const { postId } = Route.useParams()
  return (
    <article id="post-detail">
      <h3 id="post-title">{data.title}</h3>
      <p id="post-param">param={postId}</p>
    </article>
  )
}
```

`createFileRoute('/posts/$postId')` 的字符串不是随便写的：它必须命中生成器产出的路由路径，下面「类型怎么流」会看到写错时 tsc 列出的合法值清单。

### 3.4. 入口与 Register

```tsx
import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider, createRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

const router = createRouter({ routeTree })

// 作用：声明合并，把 router 的精确类型注册给全局的 Link / useNavigate / useParams
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
)
```

`Register` 声明合并是导出组件能拿到类型的关键：`Link`、`useNavigate`、`useParams` 这些从库里导出的函数不知道你项目里的 `router` 长什么样，靠 `interface Register { router: typeof router }` 把整棵路由树的类型注册进去。漏掉这一步，它们会退回宽泛类型，`to` 不再被校验。

### 3.5. 生成物 routeTree.gen.ts

实验里 `routeTree.gen.ts` 4122 字节，`FileRoutesByPath` 的 5 个键正是上面那 5 条路由：

```text
routeTree.gen.ts 大小: 4122 字节, 生成路由数: 5
FileRoutesByPath 键: /, /posts, /files/$, /posts/, /posts/$postId
```

生成器写出的核心结构（节选）：

```ts
export interface FileRoutesByFullPath {
  '/': typeof IndexRoute
  '/posts': typeof PostsRouteWithChildren
  '/files/$': typeof FilesSplatRoute
  '/posts/$postId': typeof PostsPostIdRoute
  '/posts/': typeof PostsIndexRoute
}

// 作用：为每个文件路由路径登记 id、fullPath、父路由，供 createFileRoute 约束路径字面量
interface FileRoutesByPath {
  '/posts/$postId': {
    id: '/posts/$postId'
    path: '/$postId'
    fullPath: '/posts/$postId'
    preLoaderRoute: typeof PostsPostIdRouteImport
    parentRoute: typeof PostsRoute
  }
}

export const routeTree = rootRouteImport
  ._addFileChildren(rootRouteChildren)
  ._addFileTypes<FileRouteTypes>()
```

这个文件由插件在 `vite dev` / `vite build` 时自动更新，不要手改；和多数 TanStack Router 项目一样，实验把它提交进仓库，这样单独跑 `tsc` 时类型已经在。

## 4. 进阶：四种类型安全能力

### 4.1. 路径与 params：编译期直接拦住

合法用法（`experiments/valid-usage.tsx`）覆盖了静态路径、带 search 的路径、带 params 的动态路径和 splat：

```tsx
export function ValidLinks() {
  return (
    <>
      <Link to="/">Home</Link>
      <Link to="/posts" search={{ page: 2, sort: 'price' }}>Posts</Link>
      <Link to="/posts/$postId" params={{ postId: '42' }}>Post</Link>
      <Link to="/files/$" params={{ _splat: 'a/b.txt' }}>File</Link>
    </>
  )
}
```

`tsc --noEmit` 对主配置（含合法样本与全部路由文件）exit=0、0 错误。同一套类型下放 5 个故意的错误（`experiments/type-errors.tsx`），tsc 逐条报错，报错行数 5：

| 错误写法 | tsc 报错（节选） |
| --- | --- |
| `<Link to="/postz" />` | TS2820: Type `'"/postz"'` is not assignable to type `'"." \| ".." \| "/" \| "/files/$" \| "/posts" \| "/posts/$postId"'`. Did you mean `'"/posts"'`? |
| `<Link to="/posts/$postId" />` | TS2741: Property `'params'` is missing ... but required in type `MakeRequiredPathParams<..., "/posts/$postId">` |
| `params={{ postId: 123 }}` | TS2322: Type `'number'` is not assignable to type `'string'` |
| `search={{ page: 'two', sort: 'newest' }}` | TS2322: Type `'string'` is not assignable to type `'number'` |
| `getRouteApi('/posts/$postId').useParams().page` | TS2339: Property `'page'` does not exist on type `'{ postId: string; }'` |

第一条尤其能说明问题：报错不是泛泛的「类型不匹配」，而是直接列出当前路由树里所有合法 `to` 值，并给出拼写建议。params 的类型来自动态段 `$postId`，`/posts/$postId` 的 params 里只有 `postId: string`，读 `.page` 会被属性检查拦住。

### 4.2. search params：Zod schema 直接当 validateSearch

```tsx
import { Outlet, createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

const postsSearchSchema = z.object({
  // 作用：非法值回退到默认，而不是让整页报错
  page: z.number().catch(1).default(1),
  sort: z.enum(['newest', 'oldest', 'price']).catch('newest').default('newest'),
})

export const Route = createFileRoute('/posts')({
  // 作用：URL 上的 search 先过 Zod，组件里拿到的 search 一定符合 schema 类型
  validateSearch: postsSearchSchema,
  loader: async () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    setTimeout(resolve, 60)
    await promise
    return { section: 'posts', loadedAt: Date.now() }
  },
  component: PostsLayout,
})

function PostsLayout() {
  const search = Route.useSearch()
  return (
    <section id="posts-layout">
      <p id="posts-search">page={search.page}, sort={search.sort}</p>
      <Outlet />
    </section>
  )
}
```

Zod v4 的 schema 可以直接传给 `validateSearch`（v4 前用 `@tanstack/zod-adapter` 包一层）。实测 jsdom 里的三种 URL：

```text
/posts -> page=1, sort=newest
/posts?page=3&sort=price -> page=3, sort=price
/posts?page=abc&sort=hot -> page=1, sort=newest（非法值回退默认）
```

`.catch` 与 `.default` 分工不同，实测里两个都要：

- `.catch(1)`：URL 上是 `page=abc` 这类非法值时回退成 1，不抛错、不进 `errorComponent`；
- `.default(1)`：让 search 输入变成可省略，`<Link to="/posts" />` 才不会报「缺少 search」。

只写 `.catch(1)` 时我们观察到 `Link to="/posts/$postId"` 也被要求带 `search`，因为 schema 的输入类型仍是必填；补上 `.default` 后才变成可选输入、必选输出。反过来只写 `.default` 不写 `.catch`，非法 search 会走校验失败（进错误组件）而不是回退。两者组合既让 `Link` 可以不传 search，又让坏 URL 有兜底值。

### 4.3. loader：类型流入，父子并行，父级不重跑

父路由 `posts.tsx` 和子路由 `posts.$postId.tsx` 各有一个 60ms 的 loader。jsdom 运行时实测：

```text
/ -> Home
/posts/42 -> Post 42, param=42
首次导航耗时: 86ms（父 loader 与子 loader 各 60ms 并行；串行约 120ms）
父 loader 耗时: parent-loader-ms=61, 子 loader 耗时: child-loader-ms=70
/posts/43 -> Post 43, 第二次导航耗时: 64ms
父布局 DOM 复用: true, 根布局 DOM 复用: true
父 loader 未重跑: true
```

三点结论：

1. **父子 loader 并行**：两个 60ms 的 loader 总耗时 86ms（含渲染），不是串行的约 120ms；两个 loader 的耗时分别记录为 61ms 和 70ms，起点相同。
2. **父布局不重建**：从 `/posts/42` 切到 `/posts/43`，`posts-layout` 与 `root-layout` 的 DOM 节点都是同一个引用；父 loader 的 `loadedAt` 没变，说明父级 loader 没有重跑，只跑了子 detail loader（整次导航 64ms）。
3. **类型一条链**：`loader` 入参里的 `params.postId` 是 `string`，返回值 `{ id, title, ms }` 直接推给 `Route.useLoaderData()`；组件里的 `data.title`、`Route.useParams()` 都不用写泛型或类型断言。

如果 loader 依赖 search params，用 `loaderDeps` 把它们显式声明成缓存依赖（官方文档建议只放 loader 真正用到的字段，不要把整个 search 对象丢进去，否则任何 search 变化都会让路由重载）。

### 4.4. 自动代码分割：实测 1 个文件 vs 6 个文件

`autoCodeSplitting: true` 时，插件把路由组件等非关键配置拆成懒加载 chunk，`validateSearch`、`loader` 等关键配置留在入口。实验构建结果：

| 配置 | JS 文件数 | 入口大小 | 路由 chunk | 原始合计 | gzip 合计 |
| --- | --- | --- | --- | --- | --- |
| `autoCodeSplitting: true` | 6 | `index-*.js` 356.6 KB（gzip 111.5 KB） | 5 个，0.2–0.5 KB | 358.2 KB | 112.7 KB |
| `autoCodeSplitting: false` | 1 | `index-*.js` 355.2 KB（gzip 110.9 KB） | 无 | 355.2 KB | 110.9 KB |

拆出来的 5 个路由 chunk 对应首页 `index.tsx`（0.3 KB）、`posts` 布局（0.5 KB）、`posts.index`（0.3 KB）、`posts.$postId`（0.4 KB）、`files.$`（0.2 KB）；根布局 `__root.tsx` 的导航与 404 仍在入口里（根路由不拆）。这个 demo 的组件只有几十行，所以路由 chunk 很小，入口还因为懒加载边界从 355.2 KB 涨到 356.6 KB（gzip 110.9 → 111.5 KB）；真实项目里路由组件大了以后，入口只保留关键配置，收益才会出来。

## 5. 文件即路由的设计原理

### 5.1. 编译期：从文件名到 routeTree.gen.ts

TanStack Router 的文件路由把文件名当作路由语法解析：

| 写法 | 含义 | 例子 → 路由 |
| --- | --- | --- |
| 目录 | 嵌套一层 | `posts/index.tsx` → `/posts/` 作为 `/posts` 的子路由 |
| `.` | 平铺写法表示嵌套 | `posts.$postId.tsx` → `/posts/$postId` |
| `$param` | 动态段 | `posts.$postId.tsx` → `/posts/$postId`，参数 `postId` |
| `$` | splat 通配 | `files.$.tsx` → `/files/$`，参数 `_splat` |
| `_前缀` | 无路径布局路由 | `_auth.tsx` → 不占 URL 段，只包一层布局 |
| `_后缀` | 脱离父布局 | `posts_.$postId.edit.tsx` → 挂在根布局下，而非 `/posts` 布局内 |
| `route.tsx` | 目录自身的布局文件 | `posts/route.tsx` → `/posts` 的布局 |
| `__root.tsx` | 根路由 | 所有页面的壳，无路径 |

目录嵌套和点分平铺可以混用；生成器扫描 `src/routes` 后，把每个文件解析成路由节点，写出 `routeTree.gen.ts`。生成物里有 5 个关键接口/类型：

- `FileRoutesByFullPath`：`fullPath → Route 类型`；
- `FileRoutesByTo`：`to → Route 类型`（不含布局路由）；
- `FileRoutesById`：`id → Route 类型`；
- `FileRouteTypes`：把上面几个汇总成 `fullPaths`、`to`、`id` 字面量联合；
- `FileRoutesByPath`：通过 `declare module '@tanstack/react-router'` 做模块扩展，登记每个路径的 `id`、`path`、`fullPath`、`preLoaderRoute`、`parentRoute`。

最后 `routeTree = rootRouteImport._addFileChildren(rootRouteChildren)._addFileTypes<FileRouteTypes>()` 把整棵树交给 `createRouter`，类型就位。

### 5.2. 类型怎么流到各个 API

1. **`createFileRoute('/posts/$postId')`**：泛型参数被 `FileRoutesByPath` 的键约束，路径写错就是编译错误；它返回的 `Route` 对象自带 `useParams` / `useSearch` / `useLoaderData`，各自的类型从该路由节点的 params、`validateSearch` 返回值、loader 返回值推断。
2. **`Register` 声明合并**：把 `typeof router` 注册进库的全局类型，导出的 `Link`、`useNavigate`、`useParams` 才能按 `to` 字面量求出合法的 `params` 与 `search`。
3. **`validateSearch` 的输出**：schema 的输出类型就是 `Route.useSearch()` 的返回类型，同时流向子路由和 `loaderDeps`；
4. **`loader` 的返回**：直接流向 `Route.useLoaderData()`；需要跨文件读取某个路由的 hook 时用 `getRouteApi('/posts/$postId')`。

这就是为什么路径、params、search、loader 四件事能串起来：它们都不是独立手写的类型，而是从同一个生成的 `FileRoutesByPath` / 路由节点类型一路派生出来的。

### 5.3. 运行时：匹配、并行加载与内置缓存

- **匹配与校验顺序**：路由匹配（解析 params、校验 search）→ `beforeLoad` 沿父链执行 → 匹配路由的 loader 并行执行 → 渲染。根路由的 `notFoundComponent` 在 `/missing` 时渲染出 `Not Found`；`/files/docs/readme.txt` 命中 `/files/$`，`Router.useParams()._splat` 拿到 `docs/readme.txt`。
- **loader 并行**：同一层级的匹配路由 loader 同时启动（实验里的 86ms 总耗时），父链的 `beforeLoad` 是串行的；loader 读取的是已经过 `validateSearch` 的 search 和解析好的 params。
- **内置 SWR 缓存**：官方文档给的默认值是 `staleTime 0`、`preloadStaleTime 30 秒`、`gcTime 5 分钟`、`staleReloadMode 'background'`；`loaderDeps` 的返回值作为缓存键的一部分。父级布局在子路由切换时不重跑 loader（实验里 `posts-loaded-at` 未变）就是匹配到了缓存中的父级数据。
- **代码分割边界**：`autoCodeSplitting` 把 `component`、`errorComponent`、`pendingComponent`、`notFoundComponent` 拆成按需 chunk；`path` 解析、`validateSearch`、`beforeLoad`、`loader` 等决定「能不能匹配、要不要加载」的关键配置留在入口。`__root.tsx` 永远渲染，不参与代码分割。

## 6. 常见坑

- **Vite 插件顺序**：`tanstackRouter()` 必须写在 `react()` 之前，否则路由生成与自动分割不生效。
- **`routeTree.gen.ts` 不要手改**：它由插件在 dev/build 时重写；改文件名或增删路由后重新构建一次再跑类型检查。
- **`createFileRoute` 的路径必须带尾斜杠区分 index**：`posts.index.tsx` 的 id 是 `/posts/`，`posts.tsx` 的 id 是 `/posts`；写错时 tsc 会列出全部合法路径。
- **别漏 `Register`**：漏掉声明合并后 `Link` 的 `to` 退化成宽泛类型，路径校验失效。
- **Zod 的 `.catch` 与 `.default` 不是一回事**：`.catch` 负责非法值回退但输入仍可能必填；`.default` 让输入可省略但不兜底非法值；用 `.catch(1).default(1)` 组合，才能既不强制传 search，又能让坏 URL 回退。
- **`loaderDeps` 只放 loader 真正读取的字段**：把整个 search 对象作为依赖，会让页面上任何 search 变化都触发重载。
- **根路由不参与代码分割**：`__root.tsx` 的组件和 404 逻辑始终在主包，别往根路由里塞重内容。
- **jsdom 里跑 `RouterProvider`**：Node 条件会解析到 `@tanstack/router-core/isServer` 的服务端构建，需用 `NODE_ENV=test` 或浏览器条件运行，否则会跳过客户端 Transitioner 而崩溃（实验脚本里已处理）。

## 7. 重点总结

- React Router 的类型提示只在 Framework mode 里有（`routes.ts` + `react-router typegen` 生成 `+types/*.d.ts`）；TanStack Router 把类型做进路由器本身，保留自选构建工具的空间，这就是换过来的核心理由。
- 文件即路由的主链路：`src/routes` 文件名 → 解析路由节点 → 生成 `routeTree.gen.ts`（`FileRoutesByPath` / `FileRoutesByFullPath` / `FileRouteTypes`）→ `createFileRoute` 约束路径、`Register` 注入全局、`validateSearch` 与 `loader` 输出类型。
- 实测：6 个路由文件生成 5 条路由；5 类路径/params/search/属性错误全部在 tsc 阶段被拦住，合法样本 0 错误；父子 loader 各 60ms 并行总耗时 86ms，父 loader 在子路由切换时不重跑；`autoCodeSplitting` 产出 6 个 JS 文件（入口 356.6 KB + 5 个 0.2–0.5 KB 路由 chunk），关闭时 1 个文件 355.2 KB。
- 容易忽略的边界：Vite 插件顺序、`routeTree.gen.ts` 是生成物、`Register` 不能漏、Zod 的 `.catch` 与 `.default` 各管一段、根路由不拆包。

## 8. 参考

- TanStack Router：[Quick Start](https://tanstack.com/router/latest/docs/framework/react/quick-start)
- TanStack Router：[File-Based Routing](https://tanstack.com/router/latest/docs/routing/file-based-routing)
- TanStack Router：[Type Safety](https://tanstack.com/router/latest/docs/guide/type-safety)
- TanStack Router：[Search Params](https://tanstack.com/router/latest/docs/guide/search-params)
- TanStack Router：[Data Loading](https://tanstack.com/router/latest/docs/guide/data-loading)
- TanStack Router：[Code Splitting](https://tanstack.com/router/latest/docs/guide/code-splitting)
- React Router：[Type Safety](https://reactrouter.com/explanation/type-safety)
- 本站：[React 入门 07：路由、嵌套路由、loader 与 hydrate](/2026/12/react-basics-06/)
- 本站：[React 入门 06：React Router 三种模式怎么选](/2026/12/react-router-modes/)
- 实验代码与原始输出：[labs/tanstack-router](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/tanstack-router)
