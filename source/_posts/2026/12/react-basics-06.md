---
title: React 入门 07：路由、嵌套路由、loader 与 hydrate——从 URL 匹配到首屏接管
date: 2026-12-14 20:29:08
description: 路由负责把 URL 映射成可渲染的组件树，嵌套路由用父布局 + Outlet + index 路由拼出页面结构，loader 在渲染前并行取数并把旧页面留在 pending 状态，hydrate 则把服务端 HTML 接管成可交互应用。用 React 19.3.1 + React Router 8.5.4 + jsdom 实测：嵌套布局 DOM 节点复用、导航中 useNavigation 为 loading、父子 loader 同时开始总耗时约 62ms 而非 120ms、hydrateRoot 复用按钮节点且事件在 hydrate 后才生效、首屏文本失配触发 onRecoverableError。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React Router
  - React
cover: /img/2026/12/react-routing.jpg
---

> 这是「React 入门」专栏的第 7 篇，上一篇是 [React Router 三种模式怎么选](/2026/12/react-router-modes/)。上一篇讲了 Declarative / Data / Framework 三种模式的关系；这篇把视角收到四个最常用的概念：路由、嵌套路由、loader、hydrate。
>
> 一句话串起来：**路由决定「渲染谁」，嵌套路由决定「渲染在父布局的哪里」，loader 决定「渲染前拿到什么数据」，hydrate 决定「首屏服务端 HTML 怎么变成可交互页面」。** 实验用 React 19.3.1 + React Router 8.5.4 + jsdom 跑了一遍，代码在 `labs/react-router-nested`。

## 1. 结论先行

| 概念 | 回答的问题 | 关键 API | 实测结论 |
| --- | --- | --- | --- |
| 路由 | URL 对应哪个页面组件 | `createBrowserRouter`、`RouterProvider`、`useParams` | `/users/ada` 匹配到详情组件，`params.id === "ada"` |
| 嵌套路由 | 子页面渲染在父布局的哪里 | `children`、`<Outlet />`、`index: true` | 从 `/users` 切到 `/users/ada`，父布局和根布局 DOM 节点都复用 |
| loader | 渲染前怎么拿到数据、导航时怎么等待 | `loader`、`useLoaderData`、`useNavigation` | 父子 loader 同时开始，总耗时约 62ms（串行约 120ms）；导航中旧页面仍可见，`nav=loading` |
| hydrate | 服务端 HTML 怎么接管成可交互 | `hydrateRoot`、`clientLoader.hydrate`、`HydrateFallback` | 按钮 DOM 节点复用；hydrate 前点击无效，hydrate 后点击计数从 0 变 1；首屏不一致触发 `onRecoverableError` |

三条原则：

1. **嵌套路由不是把组件套起来，而是让父路由通过 `<Outlet />` 留出子路由的位置**；父布局会跨子路由导航复用。
2. **loader 在组件渲染前执行，且匹配到的父子 loader 并行执行**；loader 不在 React 渲染树里，不能调用 Hook。
3. **hydrate 要求服务端和客户端首屏输出一致**；它复用现有 DOM 并绑定事件，不会像 `createRoot` 那样从空容器重新创建。

## 2. 路由：从 URL 到组件

React Router 的 Data 模式用路由对象描述「路径 → 组件」，再用 `RouterProvider` 把路由器挂到 React 根节点上：

```tsx
import { createBrowserRouter, RouterProvider } from 'react-router';

function Home() {
  return <h1>Home</h1>;
}

const router = createBrowserRouter([
  { path: '/', Component: Home },
]);

createRoot(document.getElementById('root')!).render(
  <RouterProvider router={router} />,
);
```

几个要点：

- **`Component` 是首字母大写的配置项**，值是组件本身，不是 JSX 元素；也可以写 `element: <Home />`，但 `Component` 更利于 React Router 做后续优化。
- **路由器要放在模块顶层**。如果放进组件函数里，每次渲染都会重新创建 router，状态和订阅会被反复重置。
- **动态段用 `:` 开头**：`path: 'users/:id'` 会匹配 `/users/ada`，并把 `{ id: 'ada' }` 传给 loader 和组件。

读取参数用 `useParams`：

```tsx
import { useParams } from 'react-router';

function UserDetail() {
  const { id } = useParams();
  return <h1>User: {id}</h1>;
}
```

导航用 `<Link>` 或 `useNavigate`。普通链接用 `<Link to="/users/ada">`，它渲染成 `<a>` 但走客户端路由，不会整页刷新；需要在事件处理函数里跳转时用 `navigate('/login')`。

实测中 `/users/ada` 匹配到详情组件，组件读到的 `params.id` 是 `ada`，对应的 loader 只调用了 1 次。

## 3. 嵌套路由：父布局、index 与 Outlet

多页面应用通常有稳定的外壳：顶部导航、侧边栏、内容区。把外壳做成父路由，把变化的页面做成子路由，就是嵌套路由。

```tsx
import { Outlet, useNavigation } from 'react-router';

function RootLayout() {
  const navigation = useNavigation();
  return (
    <div id="root-layout">
      <header>My App</header>
      <span>{navigation.state}</span>
      <Outlet />
    </div>
  );
}

function UsersLayout() {
  return (
    <section id="users-layout">
      <h2>Users</h2>
      <Outlet />
    </section>
  );
}

const router = createBrowserRouter([
  {
    path: '/',
    Component: RootLayout,
    children: [
      { index: true, Component: Home },
      {
        path: 'users',
        Component: UsersLayout,
        children: [
          { index: true, Component: UsersIndex },
          { path: ':id', Component: UserDetail, loader: userLoader },
        ],
      },
      { path: '*', Component: NotFound },
    ],
  },
]);
```

这段配置对应的 URL 和组件树：

| URL | 匹配到的路由 | 渲染结果 |
| --- | --- | --- |
| `/` | `RootLayout > Home` | 根布局里放首页 |
| `/users` | `RootLayout > UsersLayout > UsersIndex` | 两层布局里放用户列表默认页 |
| `/users/ada` | `RootLayout > UsersLayout > UserDetail` | 两层布局里放用户详情 |
| `/missing` | `RootLayout > NotFound` | 根布局里放 404 |

### 3.1. 父路径自动拼接

子路由的 `path` 不需要重复父路径。父路由是 `users`，子路由是 `:id`，React Router 会自动拼成 `/users/:id`；如果把子路由写成 `/users/:id`（以 `/` 开头），它会被当成绝对路径，脱离父路由的 `Outlet` 层级。

### 3.2. index 路由是父路径的默认页

`{ index: true }` 不是 `/index`，而是**父路由 URL 本身**的默认子路由。所以访问 `/users` 时，`UsersLayout` 的 `<Outlet />` 里渲染 `UsersIndex`；访问 `/users/ada` 时渲染 `UserDetail`。

注意：index 路由不能再有 `children`，它必须是叶子节点。

### 3.3. 布局路由：只嵌套渲染，不增加 URL 段

如果父路由只提供布局、不想在 URL 里多一段，可以省略 `path`：

```tsx
const router = createBrowserRouter([
  {
    Component: MarketingLayout,
    children: [
      { index: true, Component: Home },
      { path: 'contact', Component: Contact },
    ],
  },
]);
```

`Home` 和 `Contact` 都渲染在 `MarketingLayout` 的 `Outlet` 里，但 URL 仍然是 `/` 和 `/contact`。这类路由叫布局路由（layout route）；它适合多个页面共享同一套视觉结构，但不需要在 URL 里体现分组名。

### 3.4. 实测：父布局跨导航复用

实验从 `/users` 开始，此时页面显示 `Users index`、`nav: idle`。点击/触发跳转到 `/users/ada` 时，详情 loader 等待 40ms：

```text
/users -> index: Users index, nav: idle
导航中 -> nav: loading, 旧页面仍可见: Users index
/users/ada -> Ada (params id=ada), nav: idle
父布局 DOM 复用: true, 根布局 DOM 复用: true
detail loader 次数: 1
/missing -> Not Found
```

两个结论：

- **导航期间旧页面没有消失**，只是 `useNavigation().state` 变成 `loading`；如果你在根布局里渲染顶部进度条，用这个状态就够了。
- **父布局 DOM 节点复用了**：切换 `/users` → `/users/ada` 时，`#users-layout` 和 `#root-layout` 都是同一个 DOM 节点，不会卸载重建；只有 `Outlet` 里的子内容从 `UsersIndex` 换成了 `UserDetail`。

这也是嵌套路由最实际的价值：**公共布局只挂载一次，切页面时输入框、滚动容器和侧边栏状态不会被重置。**

## 4. loader：渲染前把数据准备好

loader 是路由对象上的取数函数。React Router 在渲染路由组件之前调用它，把返回值放进路由的 `loaderData`，组件通过 `useLoaderData()` 或 Framework 模式的 `loaderData` prop 读取。

```tsx
import { useLoaderData } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';

async function userLoader({ params }: LoaderFunctionArgs) {
  const res = await fetch(`/api/users/${params.id}`);
  if (!res.ok) {
    throw new Response('Not Found', { status: 404 });
  }
  return res.json();
}

function UserDetail() {
  const user = useLoaderData() as { name: string };
  return <h1>{user.name}</h1>;
}
```

### 4.1. loader 的入参

- `params`：当前路由匹配到的动态段，比如 `:id`。
- `request`：一个标准 `Request` 对象，包含 URL、headers、signal 等；取消请求可以用 `request.signal`。
- `context`：Data 模式下通过 `getContext` 注入的上下文；Framework 模式下由 middleware 写入。

loader 的返回值会做序列化/反序列化，字符串、数字、数组、对象、Date、Map、Set 等常见结构都能传；但不要依赖函数或非可序列化值。

### 4.2. loader 不在 React 渲染树里

这是最容易踩的坑：**loader 里不能调用 `useState`、`useContext`、`useNavigate` 等 Hook**。它不是组件，只是一次普通异步函数调用。需要用户、主题、数据库连接时，通过 `context` 参数、请求头或模块级服务传入。

另外，React Router 官方特别说明：**匹配到的 loader 是并行执行的，父 loader 不能替子 loader 做鉴权**。因为子 loader 可能被独立请求（例如 fetcher、局部导航），每个受保护的路由都要自己校验权限。

### 4.3. 父子 loader 并行，而不是瀑布

实验里父路由 `/report` 和 index 子路由各有一个耗时 60ms 的 loader：

```tsx
const router = createMemoryRouter([
  {
    path: '/report',
    Component: ReportLayout,
    loader: async () => {
      await sleep(60);
      return 'parent-data';
    },
    children: [
      {
        index: true,
        Component: ReportIndex,
        loader: async () => {
          await sleep(60);
          return 'child-data';
        },
      },
    ],
  },
]);
```

实测事件顺序和耗时：

```text
事件顺序: parent:start@1ms -> child:start@1ms -> parent:end@61ms -> child:end@62ms
总耗时: 62ms（串行约 120ms）
首次可见内容: parent-data + child-data
父组件渲染次数: 1, 子组件渲染次数: 1
```

如果写成「父组件挂载后再请求子数据」的瀑布流，60ms + 60ms 至少 120ms；React Router 把父子 loader 放在同一轮并行执行，总耗时约 62ms。并且组件只在数据准备好后渲染 1 次，不会先渲染一个 loading 状态再渲染数据。

### 4.4. 导航 pending：旧页面留着，新页面等数据

在布局组件里用 `useNavigation` 可以读当前导航状态：

```tsx
function RootLayout() {
  const navigation = useNavigation();
  return (
    <>
      {navigation.state === 'loading' && <div className="top-progress" />}
      <Outlet />
    </>
  );
}
```

实测从 `/users` 导航到 `/users/ada` 的过程中：

```text
导航中 -> nav: loading, 旧页面仍可见: Users index
```

也就是：**路由切换时先保留旧页面，等目标路由的 loader 完成后才提交新页面**。这比在组件里 `useEffect` + `setLoading(true)` 更平滑，不会出现「空白闪一下」。

### 4.5. loader 抛错交给 ErrorBoundary

loader 里抛出的 `Response` 或 `Error` 会交给同一路由的 `ErrorBoundary`（或最近的祖先错误边界），不会变成白屏：

```tsx
function BoomError() {
  const error = useRouteError();
  return <p>{error instanceof Error ? error.message : '加载失败'}</p>;
}

const router = createBrowserRouter([
  {
    path: '/',
    Component: () => <p>ok</p>,
    loader: () => {
      throw new Error('loader failed');
    },
    ErrorBoundary: BoomError,
  },
]);
```

实测错误边界渲染出的内容是 `loader failed`。

## 5. hydrate：让 SSR HTML 可交互

前面三节都是客户端路由。到了 SSR（服务端渲染），流程多了一步：服务端先把组件渲染成 HTML 发给浏览器，浏览器拿到 HTML 后已经能看到内容，但还不能响应事件；等 JS 加载完成，React 通过 `hydrateRoot` 接管这份 HTML，绑定事件处理器，让它变成真正可交互的应用。

### 5.1. React 层：renderToString + hydrateRoot

```tsx
// 服务端入口：把 React 组件渲染成 HTML 字符串
import { renderToString } from 'react-dom/server';

const html = renderToString(<Counter />);

// 客户端入口：接管服务端输出的 HTML，不是重新创建 DOM
import { hydrateRoot } from 'react-dom/client';

const root = hydrateRoot(document.getElementById('root')!, <Counter />);
```

实验里先用 `renderToString` 生成按钮 HTML，再把它放进容器，模拟浏览器已经收到静态 HTML 的状态：

```text
SSR HTML: <button id="hydrate-btn">count: 0</button>
hydrate 前点击: count: 0
hydrate 后点击: count: 1
按钮 DOM 节点复用: true
```

关键点：

- **hydrate 前 HTML 已经可见，但没有 React 事件**。实验里在 `hydrateRoot` 之前点击按钮，文本仍然是 `count: 0`。
- **hydrate 后复用原 DOM 节点**，不是清空容器重新建一个按钮；实验里 `hydrate` 前后的按钮是同一个节点对象。
- **`hydrateRoot` 只用于服务端已经输出 HTML 的场景**。如果容器是空的、纯客户端渲染，用 `createRoot`，不要用 `hydrateRoot`。

### 5.2. 首屏必须一致，否则会触发 hydration 错误

React 要求 `hydrateRoot` 传入的 React 树和服务端渲染的树输出一致。常见不一致来源：

- 渲染函数里直接用 `new Date()`、`Math.random()`、`Date.now()`，服务端和客户端算出不同结果。
- 渲染函数里根据 `typeof window !== 'undefined'` 切换内容；服务端没有 `window`，客户端有，首屏直接不同。
- 在渲染期间读 `localStorage`、`window.matchMedia`、用户时区等浏览器状态。
- 服务端和客户端拿到的数据不同，比如服务端用 cookie 个性化、客户端却先渲染默认值。

实验里让服务端渲染 `server`、客户端渲染 `client`，并传入 `onRecoverableError`：

```text
服务端 HTML: <p id="mismatch">server</p>
onRecoverableError 次数: 1
console.error 次数: 0
回退后的 DOM: client
recoverable 摘要: Hydration failed because the server rendered text didn't match the client. As a result this tree wil
```

React 会报告可恢复错误并回退到客户端渲染，把内容修正成 `client`，但这不是「没问题」：**恢复有代价，事件和状态可能不一致，React 官方要求把 hydration mismatch 当 bug 修**。需要客户端专属内容时，用 `useEffect` 里的 state 做两段渲染；确实无法避免的时间戳可以给单个元素加 `suppressHydrationWarning`，但它只是一层逃生舱，只作用一层，不会修补不匹配的文本。

### 5.3. React Router 框架层的 hydrate

在 React Router 的 Framework 模式下，SSR 不是简单地把 `renderToString` 接上就完事，路由和 loader 也参与进来：

1. 服务端收到请求，按 URL 匹配路由。
2. 服务端并行执行匹配路由的 `loader`，拿到 `loaderData`。
3. 服务端把 HTML 和序列化后的 `loaderData` 一起发给浏览器。
4. 浏览器加载 JS 后，React Router 用同一份路由树和 `loaderData` 进行 hydrate；首屏不会重新请求服务端 `loader`。
5. 之后的客户端导航由浏览器 fetch 服务端 loader（React Router 自动发请求），不再走整页 SSR。

服务端入口可以写成这样（Framework 模式下由 `@react-router/dev` 接管）：

```tsx
// loader 在服务端执行，返回数据给路由组件
export async function loader({ params }: Route.LoaderArgs) {
  const product = await fakeDb.getProduct(params.pid);
  return product;
}

// 服务端 HTML 输出和客户端 hydrate 时都会渲染这个组件
export default function Product({ loaderData }: Route.ComponentProps) {
  return <h1>{loaderData.name}</h1>;
}
```

如果路由需要在 hydration 阶段先在浏览器取数据，用 `clientLoader`；默认情况下客户端导航才跑 `clientLoader`，想要首屏 hydration 时也跑，需要显式标记 `clientLoader.hydrate = true`，并导出 `HydrateFallback` 作为等待期间的占位：

```tsx
export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const res = await fetch(`/api/products/${params.pid}`);
  return res.json();
}

// 强制在 hydration 阶段执行 clientLoader
clientLoader.hydrate = true as const;

export function HydrateFallback() {
  return <div>Loading...</div>;
}
```

两者的区别：

| 场景 | 使用的 loader | 首屏数据怎么来 |
| --- | --- | --- |
| SSR + 服务端 `loader` | 服务端执行，客户端导航时通过 fetch 再请求 | HTML 里序列化的 `loaderData` |
| 纯浏览器数据 `clientLoader` | 只在浏览器执行 | hydration 时执行（需 `hydrate = true`），期间显示 `HydrateFallback` |
| `loader` + `clientLoader` 同时存在 | SSR 首屏走 `loader`，后续客户端导航走 `clientLoader` | 首屏用服务端数据，客户端可再用 `serverLoader()` 合并 |

还要分清两个层次：

- **`hydrateRoot` 是 React 的能力**：把已有的服务端 HTML 接管成可交互 DOM。
- **React Router Framework 模式是框架能力**：把路由匹配、服务端 loader、数据序列化、hydrate、客户端导航串成一套流程。
- **Data 模式不会自动 SSR**：`createBrowserRouter` 只是客户端数据路由；想在 Data 模式做 SSR，需要自己接 `createStaticHandler` / `createStaticRouter` 这套静态路由 API，或者直接用 Framework 模式。

## 6. 四个概念串起来：一次首屏与一次导航

把四个概念放在同一条时间线上：

**首屏（SSR）**

1. 浏览器请求 `/users/ada`。
2. 服务端匹配 `RootLayout > UsersLayout > UserDetail`。
3. 并行执行匹配路由的 `loader`；这里只有 `UserDetail` 有 loader，拿到 `Ada`。
4. 服务端渲染 HTML，把 `loaderData` 序列化进页面响应。
5. 浏览器先看到静态 HTML；JS 加载后 `hydrateRoot` 接管，事件可用，状态可更新。
6. 如果某路由配置了 `clientLoader.hydrate = true`，hydration 期间会先渲染 `HydrateFallback`，等浏览器 loader 完成再渲染组件。

**站内导航（CSR）**

1. 点击 `<Link to="/users/ada">` 或调用 `navigate('/users/ada')`。
2. React Router 匹配新 URL，找出需要执行 loader 的路由。
3. 并行执行 loader；期间 `useNavigation().state` 为 `loading`，旧页面保持可见。
4. loader 完成后提交新路由：根布局和 `UsersLayout` 复用，`Outlet` 里的 `UsersIndex` 换成 `UserDetail`。

用表格对比两种入口：

| 阶段 | 首屏 SSR | 客户端导航 |
| --- | --- | --- |
| 路由匹配 | 服务端完成 | 浏览器完成 |
| loader | 服务端并行执行 | 浏览器并行请求（或执行 clientLoader） |
| 首屏内容 | 服务端 HTML，先可见 | 旧页面保持可见 |
| hydrate/createRoot | `hydrateRoot` 接管 HTML | 路由树内更新，不重新创建根 |
| 布局复用 | 首次挂载 | 父布局 DOM 复用，只换 `Outlet` 内容 |

## 7. 常见坑与 checklist

1. **忘记写 `<Outlet />`**：子路由匹配到了，但父组件没有 `Outlet`，页面看起来是空白。
2. **index 路由写了 `children`**：index 必须是叶子路由；默认页要嵌套再用普通子路由。
3. **子路由路径写成绝对路径**：父路由是 `users`，子路由写 `/users/:id` 会脱离父级布局；写 `:id` 让它自动拼成 `/users/:id`。
4. **把 `createBrowserRouter` 写在组件里**：每次渲染都重建 router，导航状态和数据缓存丢失；放模块顶层。
5. **在 loader 里调用 Hook**：loader 不是组件，没有 Context/State；用 `context` 参数或请求头。
6. **以为父 loader 能保护子 loader**：匹配路由的 loader 并行执行，子 loader 可能被独立请求；每个受保护 loader 自己鉴权。
7. **把导航做成瀑布**：父 loader 里先 await 子数据，或者组件挂载后再发子请求，都会串行；父子 loader 应各自独立声明，让 React Router 并行。
8. **loader 里不处理 cancel/异常**：用 `request.signal` 透传给 fetch；错误抛 `Response`/`Error` 交给 `ErrorBoundary`。
9. **客户端渲染误用 `hydrateRoot`**：容器里没有服务端 HTML 时用 `createRoot`；`hydrateRoot` 期待已有 HTML。
10. **hydrate 首屏不确定**：渲染函数里别用 `Date.now()`、`Math.random()`、`window`/`localStorage` 分支；需要客户端专属内容用 `useEffect` 两段渲染。
11. **把 hydration mismatch 当警告忽略**：`onRecoverableError` 出现就说明服务端和客户端输出不一致，应修根因，不是压警告。
12. **以为 Data 模式自带 SSR**：Data 模式只提供 loader/action 等数据能力；SSR 要自己接静态路由或上 Framework 模式。
13. **`clientLoader.hydrate` 忘加 `as const`**：TypeScript 会把属性推断成 `boolean` 而不是字面量 `true`，类型推导会丢；写 `clientLoader.hydrate = true as const`。
14. **忘了 `HydrateFallback`**：`clientLoader.hydrate = true` 时 hydration 阶段需要占位，否则用户会看到空白；同时在 React Router 8 里没有 fallback 也可能出现开发警告。

## 8. 实测环境

- Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、React Router 8.5.4、jsdom 26.1.0。
- 脚本 `routing-lab.ts` 用 TypeScript strict，Node 原生跑 `.ts`。
- 路由实验用 `createMemoryRouter` + `RouterProvider` 在 jsdom 中模拟 `/users`、`/users/ada`、`/missing`，用 `useNavigation` 观察 pending 状态，用 DOM 节点引用对比验证布局复用。
- loader 实验：父路由和 index 子路由的 loader 各 `await sleep(60)`，记录开始/结束时间，验证并行。
- hydrate 实验：用 `renderToString` 生成 HTML 后交给 `hydrateRoot`，分别验证 hydrate 前无事件、hydrate 后事件生效、DOM 节点复用，以及服务端 `server` / 客户端 `client` 失配时触发 `onRecoverableError`。
- 不是浏览器性能 benchmark；结论只针对 API 行为和时序。
- 脚本、依赖和原始输出：[labs/react-router-nested](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-router-nested)

## 9. 重点总结

- **路由**：Data 模式用 `createBrowserRouter([...])` 把 URL 映射到组件，动态段用 `:param`，组件里用 `useParams` 读，导航用 `<Link>`/`useNavigate`；router 放模块顶层。
- **嵌套路由**：父路由配 `children` 和 `<Outlet />`，子路径自动拼接；`index: true` 是父路径默认页；`path` 省略的布局路由只嵌套不占 URL。父布局跨子路由导航复用。
- **loader**：渲染前执行、父子并行、支持 `params`/`request`/`context`；不能在 loader 中用 Hook；`useNavigation` 在导航期间给出 `loading` 且旧页面保留；错误交给 `ErrorBoundary`。
- **hydrate**：只用于服务端已有 HTML；复用 DOM 并绑定事件，首屏输出必须服务端/客户端一致；不一致触发 `onRecoverableError`。React Router Framework 模式把服务端 loader、序列化数据、hydrate 和 `clientLoader.hydrate` + `HydrateFallback` 串起来；Data 模式不自动 SSR。
- **选型边界**：纯客户端 SPA 用 `createRoot`，不需要 `hydrateRoot`；要做 SSR 且想让路由和数据一体化，用 React Router Framework 模式，而不是在组件里手工拼 `renderToString`。

## 10. 参考

- React Router：[Routing](https://reactrouter.com/start/framework/routing)
- React Router：[Data Mode Routing](https://reactrouter.com/start/data/routing)
- React Router：[Data Loading](https://reactrouter.com/start/framework/data-loading)
- React Router：[Rendering Strategies](https://reactrouter.com/start/framework/rendering)
- React Router：[Route Module](https://reactrouter.com/start/framework/route-module)
- React：[hydrateRoot](https://react.dev/reference/react-dom/client/hydrateRoot)
- 本站：[React 入门 05：常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)
- 本站：[React 入门 06：React Router 三种模式怎么选](/2026/12/react-router-modes/)
- 实验代码与原始输出：[labs/react-router-nested](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-router-nested)
