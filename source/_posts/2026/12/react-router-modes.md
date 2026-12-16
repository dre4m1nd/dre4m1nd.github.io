---
title: React 入门 06：React Router 三种模式怎么选——Declarative、Data、Framework 的优缺点
date: 2026-12-13 20:10:00
description: React Router 8 的三种模式是叠加关系：Declarative 只做路由匹配，Data 把 loader/action/ErrorBoundary 加进来，Framework 再包一层 Vite 插件、路由模块、类型生成和代码分割。用 React Router 8.5.4 + jsdom 把前两种跑出差异：Declarative 首屏先看到 loading、组件渲染 2 次；Data 的 loader 在渲染前跑完、首屏直接是数据、组件只渲染 1 次；loader 抛错由 ErrorBoundary 接住，action 后自动 revalidate，redirect 直接改路径。最后给按控制权/功能量的选型表和迁移路径。
categories:
  - 架构
tags:
  - 专栏
  - React 入门
  - React Router
  - React
cover: /img/2026/12/react-router-modes.jpg
---

> 这是「React 入门」专栏的第 6 篇，上一篇是 [常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)。
>
> React Router 不是「一个路由器」，而是三种叠加的使用模式：Declarative 只负责 URL → 组件；Data 在路由配置里加 `loader`/`action`/`ErrorBoundary`；Framework 再用 Vite 插件、`routes.ts`、类型生成和代码分割把整套应用结构接过去。
>
> 这篇按 React Router 8.5.4 讲清三种模式的边界和代价，并用 jsdom 实测前两种：Declarative 首屏先渲染 loading、组件渲染 2 次；Data 的 loader 在渲染前完成、首屏直接有数据、组件只渲染 1 次；ErrorBoundary、action、redirect 也都跑了一遍。Framework 是构建期能力，本文只按官方文档拆解，不把脚手架差异包装成性能数字。

## 1. 结论先行

React Router 官方对三种模式的定位是 **additive（叠加）**：

> The features available in each mode are additive, so moving from Declarative to Data to Framework simply adds more features at the cost of architectural control.

| 模式 | 顶层 API | 路由配置 | 数据 | 你得到什么 | 你失去什么 |
| --- | --- | --- | --- | --- | --- |
| Declarative | `<BrowserRouter>` + `<Routes>` | JSX | 组件里自己取 | 最少概念、最大控制 | loader/action/pending/错误边界/类型生成/自动分包都要自己做 |
| Data | `createBrowserRouter` + `<RouterProvider>` | 路由对象 | `loader` / `action` | 渲染前取数、pending、错误边界、表单 action、fetcher | 路由配置离开 JSX；SSR、分包、类型仍要自己接 |
| Framework | Vite 插件 + `routes.ts` | 文件/配置 | 路由模块 API | 类型安全、自动代码分割、SPA/SSR/SSG、约定式结构 | 接受框架目录与构建链；更多隐式约定；小项目可能过重 |

一句话：**Declarative 是库，Data 是带数据能力的库，Framework 是框架。** 选型不是「谁更高级」，而是你愿意把多少控制权交给 React Router。

## 2. Declarative：只做路由匹配

```tsx
import { BrowserRouter, Routes, Route, useParams } from 'react-router';
import { useEffect, useState } from 'react';

function User() {
  const { id } = useParams();
  const [state, setState] = useState<{
    loading: boolean;
    data?: { name: string };
    error?: Error;
  }>({ loading: true });

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });

    fetch(`/api/users/${id}`, { signal: controller.signal })
      .then(res => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json();
      })
      .then(data => setState({ loading: false, data }))
      .catch(error => {
        if (error.name !== 'AbortError') {
          setState({ loading: false, error });
        }
      });

    return () => controller.abort();
  }, [id]);

  if (state.loading) return <p>Loading...</p>;
  if (state.error) return <p>{state.error.message}</p>;
  return <h1>{state.data?.name}</h1>;
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <Routes>
      <Route path="/users/:id" element={<User />} />
    </Routes>
  </BrowserRouter>,
);
```

**优点**

- 概念最少：URL、Route、Link、navigate、location，一下午能上手。
- 路由配置就在 JSX 里，和组件树一起读。
- 不接管数据层：Redux、TanStack Query、SWR、local-first、自己写的 fetch 层都能用。
- 迁移成本低：老项目从 v5/v6 的 `<BrowserRouter>` 过来几乎不用改。
- 适合「数据层已经有自己的 pending/缓存抽象」的应用。

**缺点**

- **首屏会先渲染 loading**：请求在组件挂载后才发；数据回来前只能展示占位。
- 每个页面重复 loading/error/race 处理；写得不好就出现旧请求覆盖新状态。
- 没有内置 `loader`/`action`/`ErrorBoundary`/`useNavigation`/`useFetcher`。
- 代码分割要手动 `React.lazy` + `Suspense`，或者路由级 `lazy`。
- 没有路由级类型生成；参数类型要自己写。

实测：

```text
首次渲染: loading
60ms 后: Ada
组件渲染次数: 2, effect 次数: 1
```

这就是 Declarative 的典型形态：**渲染 → effect 发请求 → 数据回来再渲染**。

## 3. Data：把数据加载搬进路由

```tsx
import {
  createBrowserRouter,
  RouterProvider,
  useLoaderData,
  useRouteError,
  Form,
  redirect,
} from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';

async function userLoader({ params }: LoaderFunctionArgs) {
  const res = await fetch(`/api/users/${params.id}`);
  if (!res.ok) {
    throw new Response('Not Found', { status: 404 });
  }
  return res.json();
}

function User() {
  const user = useLoaderData() as { name: string };
  return <h1>{user.name}</h1>;
}

function UserError() {
  const error = useRouteError();
  return <p>{error instanceof Error ? error.message : '加载失败'}</p>;
}

const router = createBrowserRouter([
  {
    path: '/users/:id',
    Component: User,
    loader: userLoader,
    ErrorBoundary: UserError,
  },
]);

createRoot(document.getElementById('root')!).render(
  <RouterProvider router={router} />,
);
```

**优点**

- **loader 在路由渲染前执行**：首屏直接拿到数据，不再先闪 loading。
- 内置 pending：`useNavigation().state` 可以显示全局/局部加载条。
- 路由级错误边界：loader 抛 `Response`/`Error`，由 `ErrorBoundary` 接住，不用自己包 try/catch。
- `action` + `<Form>` 处理写操作，成功后自动 revalidate loader。
- `useFetcher` 做「不跳转的提交」，适合行内编辑、点赞、搜索建议。
- 仍然是库：bundler、server、部署方式都由你决定，不像 Framework 那样接管项目结构。

**缺点**

- 路由配置从 JSX 移到对象，组件树和路由表分开读。
- **loader 不在 React 渲染里**：不能用 `useContext`、`useState` 等 Hook；需要依赖时用 `loader({ context })` 或模块级服务。
- SSR、代码分割、类型生成仍要自己接；Data 只负责数据 API。
- 新增概念：loader、action、ErrorBoundary、revalidation、fetcher、`shouldRevalidate`。
- `createBrowserRouter` 必须在组件外创建（或稳定引用），否则每次渲染重建 router。

实测差异：

```text
== Data ==
首次可见内容: Ada
loader 次数: 1, 组件渲染次数: 1

== Data ErrorBoundary ==
错误边界内容: boom

== Data action ==
action 次数: 1, loader 后内容: updated

== Data redirect ==
当前路径: /login
页面内容: login page
```

- 首屏没有 loading 中间态：loader 完成后组件才渲染。
- 错误不是白屏：`ErrorBoundary` 直接渲染 `boom`。
- 表单提交后 action 跑 1 次，loader 自动重新取数，内容从 `initial` 变 `updated`。
- loader 里 `throw redirect('/login')` 直接改路径并渲染登录页。

这就是 Data 模式的核心价值：**把「取数、提交、错误、等待」从每个组件里收回到路由层**。

## 4. Framework：把应用结构也接过去

Framework 模式在 Data 之上加了 Vite 插件：

> Framework Mode wraps Data Mode with a Vite plugin to add the full React Router experience with: type-safe `href`, type-safe Route Module API, intelligent code splitting, SPA/SSR/static rendering strategies, and more.

`vite.config.ts`：

```ts
import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [reactRouter()],
});
```

`react-router.config.ts`：

```ts
import type { Config } from '@react-router/dev/config';

export default {
  ssr: false, // 想要 SSR/SSG 就开，或配置 pre-render
} satisfies Config;
```

`app/routes.ts`：

```ts
import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  index('./routes/home.tsx'),
  route('users/:id', './routes/user.tsx'),
] satisfies RouteConfig;
```

`app/routes/user.tsx`：

```tsx
import type { Route } from './+types/user';

export async function loader({ params }: Route.LoaderArgs) {
  const res = await fetch(`/api/users/${params.id}`);
  if (!res.ok) {
    throw new Response('Not Found', { status: 404 });
  }
  return res.json();
}

export default function User({ loaderData }: Route.ComponentProps) {
  return <h1>{loaderData.name}</h1>;
}
```

**优点**

- **类型生成**：`./+types/user` 由路由配置生成，`params`、`loaderData`、`ComponentProps` 都有类型。
- **自动代码分割**：每个路由模块独立 chunk，不用手动 `React.lazy`。
- **渲染策略可选**：SPA、SSR、静态预渲染由配置决定，不用换一套路由库。
- **约定式结构**：`app/routes.ts` + route module，团队协作时边界清楚。
- **完整的数据/表单/错误/pending 能力**：Data 模式的东西都在，还多了构建期优化。
- 新项目、没有强烈架构偏好、可能要做 SSR/SEO 时，最省决策。

**缺点**

- **接管构建**：必须用 React Router 的 Vite 插件和目录约定；和自定义 bundler/多框架混用更麻烦。
- **概念更多**：route module、`+types`、`react-router.config.ts`、typegen、SPA/SSR/SSG 配置。
- **隐式约定**：文件位置、导出名（`loader`/`action`/`default`/`ErrorBoundary`）都由框架解释；不熟悉时 debugging 成本高。
- **小项目过重**：一个内部工具或纯 SPA，Data 模式往往足够，Framework 的构建链和类型生成是额外负担。
- **不是「免费 SSR」**：SSR 需要服务端运行环境、数据加载不能在浏览器假设、缓存/部署策略要单独设计；`ssr: false` 才是纯 SPA。

Framework 的收益是构建期和约定带来的，不是运行时性能数字；本文没有搭一套脚手架去比较构建耗时，因为那会把「三种模式」变成「三套模板」的对比。

## 5. 优缺点总表

| 维度 | Declarative | Data | Framework |
| --- | --- | --- | --- |
| 路由匹配/导航 | ✅ | ✅ | ✅ |
| 渲染前取数 | ❌ | ✅ `loader` | ✅ |
| 表单 action | ❌ | ✅ `action` / `Form` | ✅ |
| pending 状态 | 手写 | ✅ `useNavigation` | ✅ |
| 路由级错误边界 | 手写 | ✅ `ErrorBoundary` | ✅ |
| 非导航提交 | 手写 | ✅ `useFetcher` | ✅ |
| 自动代码分割 | ❌ | ❌（可手动 lazy） | ✅ |
| 路由类型生成 | ❌ | ❌ | ✅ |
| SPA / SSR / SSG | 自己接 | 自己接 | ✅ 配置切换 |
| 架构控制权 | 最高 | 中 | 最低 |
| 学习/迁移成本 | 最低 | 中 | 最高 |
| 适合 | 小 SPA、已有数据层、老项目 | 需要数据 API 但想自控架构 | 新应用、可能 SSR、要类型和分包 |

## 6. 怎么选

按「你愿意自己做多少」来判断，而不是按「哪个更先进」：

**选 Declarative**

- 页面很少，路由只是 URL → 组件映射。
- 数据层已经有 TanStack Query/SWR/Redux 或 local-first 同步，不需要路由再管 loading。
- 老项目已经在 `<BrowserRouter>` 上，没有迁移收益。
- 想先学 React Router 的基本概念。

**选 Data**

- 是 SPA，但想要 loader/action/错误边界/pending，不想上完整框架。
- 有自己的 bundler、server、部署方式，不想被 Vite 插件接管。
- 从 v6.4 的 data router 过来，已经习惯 route object。
- 需要 `useFetcher` 做行内提交，但不需要 SSR/类型生成。

**选 Framework**

- 新项目，没有强烈架构偏好，想直接用官方推荐结构。
- 可能在某个阶段需要 SSR/SEO/静态预渲染。
- 想要路由级类型安全、自动代码分割、约定式 route module。
- 正在从 Next.js/Remix 迁移，接受框架式结构。

官方还有一句很重要：

> Every mode supports any architecture and deployment target, so the question isn't really about if you want SSR, SPA, etc. It's about how much you want to do yourself.

也就是说，**三种模式都能做 SPA/SSR，区别是框架帮你做了多少**。不要因为「以后可能 SSR」就直接上 Framework，也不要因为「先简单点」就在 Data 已经明显省事时死守 Declarative。

## 7. 迁移路径

React Router 的功能是叠加的，迁移可以渐进：

**Declarative → Data**

1. `BrowserRouter` 换成 `createBrowserRouter` + `RouterProvider`。
2. 把组件里的请求搬到 route `loader`，用 `useLoaderData` 读。
3. 加 `ErrorBoundary`，把 try/catch 白屏换成路由级错误页。
4. 表单提交从 `onSubmit` + 手写 pending 换成 `Form` + `action`。
5. 需要局部提交时加 `useFetcher`。

**Data → Framework**

1. 加 `@react-router/dev` 和 Vite 插件。
2. 建 `app/routes.ts`，把 route object 映射到 route module 文件。
3. 把 loader/action 改成 route module 的命名导出。
4. 跑 typegen，使用 `./+types/*` 的类型。
5. 选 `ssr: false`（SPA）或开 SSR/预渲染；按部署环境调整。

官方提供两条 adoption 路径：从 component routes（`<Routes>`）和从 `RouterProvider` 渐进迁移，不需要一次性重写。

## 8. 常见坑

1. **loader 里用 Hook**：loader 不在 React 渲染树里，不能用 `useContext`/`useState`；用 `context` 参数或模块级服务。
2. **`createBrowserRouter` 写在组件里**：每次渲染重建 router，状态丢失；放模块顶层或 `useMemo`。
3. **以为 Data 模式自动 SSR**：Data 只提供数据 API，SSR 要自己接 `createStaticHandler`/`createStaticRouter` 或上 Framework。
4. **以为 Framework 一定 SSR**：`ssr: false` 就是 SPA；SSR/SSG 是配置和部署选择。
5. **action 后 loader 不更新**：默认会 revalidate；如果关掉或用了 `shouldRevalidate`，要自己保证数据新鲜。
6. **错误边界只包了子路由**：父路由 loader 抛错需要父级 `ErrorBoundary`；根路由也要有兜底。
7. **Declarative 的请求竞态**：快速切 `id` 时旧请求可能覆盖新状态；用 AbortController 或忽略标志。
8. **混合模式**：`<BrowserRouter>` 和 `createBrowserRouter` 不要同时用；一个应用只选一个顶层 router。
9. **Framework 手改 `+types`**：类型是生成的，改 route module 后跑 typegen；不要手写 `.react-router/types`。
10. **为了分包而分包**：Framework 自动按路由拆；Data/Declarative 手动 `lazy` 前先测量首屏，不要把所有组件都拆成 chunk。

## 9. 实测环境

- React Router 8.5.4、React / React DOM 19.3.1、jsdom 26.1.0、Node.js 26.14.0。
- TypeScript 7.0.2（strict，`tsc --noEmit`；脚本 `modes-lab.ts`，Node 原生跑 `.ts`）。
- Declarative 用 `MemoryRouter` + `Routes`；Data 用 `createMemoryRouter` + `RouterProvider`。
- 数据请求用 30ms `setTimeout` 模拟；action 用表单 submit 触发；不是浏览器 benchmark，只验证时序与 API 行为。
- 脚本：[labs/react-router-modes](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-router-modes)

## 10. 参考

- React Router：[Picking a Mode](https://reactrouter.com/start/modes)
- React Router：[Declarative Mode](https://reactrouter.com/start/declarative/installation)
- React Router：[Data Mode](https://reactrouter.com/start/data/custom)
- React Router：[Framework Mode](https://reactrouter.com/start/framework/installation)
- React Router：[Routing](https://reactrouter.com/start/framework/routing)
- React Router：[Rendering Strategies](https://reactrouter.com/start/framework/rendering)
- 实验代码：[labs/react-router-modes](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-router-modes)
