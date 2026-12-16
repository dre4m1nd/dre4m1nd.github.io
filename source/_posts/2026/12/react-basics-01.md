---
title: React 入门 01：React 生态全景——核心、路由、数据、样式、元框架各管什么
date: 2026-12-11 19:50:11
description: React 本身只负责把状态渲染成 UI，路由、数据请求、全局状态、样式、服务端渲染都在社区生态里。这篇把生态分成五层：核心、构建、路由、数据与状态、样式与 UI、元框架，每层回答一个问题，再给四条选型路径和一条学习顺序。看完至少知道什么时候一个 Vite 项目就够，什么时候才需要 Next.js。
categories:
  - 概念
tags:
  - 专栏
  - React 入门
  - React
  - Next.js
cover: /img/2026/12/react-basics-01.jpg
---

> 这是「React 入门」专栏的第 1 篇。React 本身很小：`react` + `react-dom` 只负责把状态渲染成 UI。你听到的 React Router、Next.js、Zustand、TanStack Query、Tailwind、shadcn/ui，全都不在 React 包里。
>
> 生态大不是缺点，但它让初学者很难判断「现在该学哪个」。这篇把 React 生态分成五层，每层只回答一个问题：构建用什么、路由怎么管、数据放哪、样式怎么写、什么时候需要元框架。最后给四条选型路径和一条学习顺序。下一篇是 [className、内联样式与 useState](/2026/12/react-basics-02/)，进入代码。

## 1. 结论先行

| 层 | 回答的问题 | 常见选择 |
| --- | --- | --- |
| 构建 | 代码怎么编译、开发服务器怎么跑 | Vite、TypeScript、ESLint |
| 路由 | URL 和页面组件怎么对应 | React Router、TanStack Router |
| 数据与状态 | 服务端数据怎么缓存、客户端状态放哪 | TanStack Query / SWR、Zustand / Jotai / Redux Toolkit、Context |
| 样式与 UI | 样式怎么组织、组件库用不用 | CSS Modules、Tailwind、shadcn/ui + Radix、MUI / Ant Design |
| 元框架 | 要不要 SSR/RSC、路由和数据要不要一体化 | Next.js、React Router 框架模式、Astro、Expo |

一句话：**React 是「视图层 + 组件模型」，其余都是可替换的零件。** 先学核心，再按问题加零件；不要一上来把整张生态表都装进项目。

## 2. React 核心给了什么，没给什么

一个最小 React 组件：

```tsx
import { useState } from 'react';

export default function App() {
  const [count, setCount] = useState(0);

  return (
    <button onClick={() => setCount(c => c + 1)}>
      count: {count}
    </button>
  );
}
```

`react` 提供的是：

- **组件模型**：UI 是状态的函数，组件可以组合。
- **JSX**：把结构写在 JavaScript 里，最终编译成 `React.createElement` 调用。
- **Hooks**：`useState`、`useEffect`、`useContext` 等，让函数组件拥有状态和生命周期能力。
- **渲染与协调**：状态变化后计算新的 UI，diff 出最小 DOM 更新。
- **事件系统**：`onClick`、`onChange` 等跨浏览器封装。

它**不提供**：

- 路由（URL → 页面）；
- 数据请求与缓存；
- 全局状态管理；
- 样式方案；
- 服务端渲染、静态生成、SEO；
- 表单、国际化、测试工具。

这不是 React 偷懒，而是它把「UI 库」和「应用框架」分开了。代价是：每个应用都要自己选一套零件，或者直接选一个帮你选好的元框架。

## 3. 五层生态地图

### 3.1 构建与语言：Vite 是纯 SPA 的默认起点

```bash
npm create vite@latest my-app -- --template react-ts
cd my-app
npm install
npm run dev
```

Vite 负责：

- 开发服务器与热更新（HMR）；
- 把 JSX/TypeScript 编译成浏览器能跑的代码；
- 生产构建、代码分割、静态资源处理。

初学阶段用 Vite 够了：启动快、配置少、概念少。Create React App 已经是过去式，新项目不要从它开始。

TypeScript 不是必须，但强烈建议：组件的 props、API 返回值、事件对象都有类型，重构时能提前发现一半的错误。ESLint/Prettier 负责风格和静态检查，属于工程习惯，不属于 React 核心。

### 3.2 路由：URL 和组件的映射

单页应用只有一个 HTML，页面切换靠前端路由：

```tsx
import { BrowserRouter, Routes, Route } from 'react-router-dom';

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/posts/:id" element={<Post />} />
      </Routes>
    </BrowserRouter>
  );
}
```

- **React Router**：最常用的声明式路由，带嵌套路由、loader/action、错误边界等数据 API；新版本也能以「框架模式」接管 SSR。
- **TanStack Router**：类型安全的路由参数和搜索参数，适合对类型和 URL 状态要求高的项目。
- **文件路由**：Next.js、React Router 框架模式等按文件目录生成路由，少写配置，但路由规则由框架约定。

路由不只是「切页面」：它还决定数据在哪加载、加载失败怎么展示、URL 参数怎么校验。选路由时先看这三件事，而不是只看 API 顺不顺手。

### 3.3 数据与状态：先分清服务端状态和客户端状态

这是 React 初学者最容易混的一层。

| 状态类型 | 例子 | 推荐 |
| --- | --- | --- |
| 组件内状态 | 输入框、开关、弹窗 | `useState` / `useReducer` |
| 跨组件但低频 | 主题、登录用户、语言 | Context |
| 跨组件且高频 | 购物车、编辑器状态 | Zustand / Jotai / Redux Toolkit |
| 服务端数据 | 列表、详情、分页 | TanStack Query / SWR |
| URL 状态 | 搜索词、筛选、页码 | 路由的 search params |

几个原则：

1. **服务端数据不要默认塞进全局状态库**。请求缓存、重试、去重、失效、分页，TanStack Query/SWR 已经做了；自己用 Redux 管一遍，等于重写一个更差的缓存层。
2. **Context 不是万能状态库**。它适合低频、范围明确的依赖注入；高频更新会让整棵子树重渲染，这时用 Zustand/Jotai 更合适。
3. **能用局部 state 就不要提升**。只有两个组件真的需要共享时才提升；提升后通过 props 传值和回调。
4. **表单单独看**：React Hook Form 负责表单状态和校验，Zod 负责 schema 校验（本站有 Zod 入门），两者经常一起用。
5. **URL 是状态**：搜索词、筛选条件放进 URL，刷新和分享才能复原；不要再在组件里存一份。

### 3.4 样式与 UI：className 只是最基础的一层

| 方案 | 适合 | 代价 |
| --- | --- | --- |
| 普通 CSS / `className` | 小项目、学习 | 全局命名冲突，需要自己约定 |
| CSS Modules | 组件级作用域，零运行时 | 需要构建支持（Vite/Next 自带） |
| Tailwind CSS | 快速写样式、设计约束统一 | 类名长，需要团队接受 |
| CSS-in-JS（styled-components / Emotion） | 样式跟着组件走、动态主题 | 运行时开销、SSR 配置、生态变化 |
| shadcn/ui + Radix | 想要可改源码的组件 + 无障碍 | 需要自己维护组件代码 |
| MUI / Ant Design | 后台、表单密集、要现成组件 | 包体积、设计风格被库约束 |

没有「唯一正确」的样式方案。判断标准：

- 团队要不要设计系统？要，Tailwind + shadcn/ui 或组件库。
- 是否强依赖 SSR？CSS-in-JS 要确认框架支持。
- 是否只是学习？先用普通 CSS/CSS Modules，把 `className` 和内联样式搞明白（下一篇文章就是这块）。

### 3.5 元框架：什么时候需要 Next.js

元框架 = React + 路由 + 数据加载 + 构建 + 渲染模式 + 部署约定。

| 框架 | 主要场景 | 渲染方式 |
| --- | --- | --- |
| **Next.js（App Router）** | 全栈 Web、SEO、内容站、电商 | RSC、SSR、SSG、ISR |
| **React Router（框架模式）** | 想要 Remix 风格的数据加载/SSR | SSR、CSR |
| **Astro** | 内容为主、少量交互 | 静态 HTML + React islands |
| **Expo** | 移动端 / React Native | 原生渲染 |
| **Gatsby** | 老的内容站项目 | SSG（新项目一般不再选） |

把这几种渲染模式分清：

- **CSR**：浏览器下载 JS，再渲染。开发简单，首屏和 SEO 较弱；后台系统常用。
- **SSR**：服务端每次请求生成 HTML。首屏快、SEO 好，但需要服务端和缓存策略。
- **SSG**：构建时生成 HTML。最快、最便宜，适合内容不常变的页面。
- **ISR**：静态页面按时间/事件增量再生成，Next.js 的特色。
- **RSC**：组件在服务端执行，直接把结果序列化给客户端；数据访问可以贴着组件写，客户端 JS 更少。需要框架/构建器支持，不是给 `react` 加个开关就能用。

**Next.js 不是「React 的升级版」**。它是一个带取舍的框架：给你路由、SSR/RSC、图片优化、部署约定，也要求你接受它的目录结构、缓存语义和服务器环境。一个纯内部后台用 Vite + React Router 往往更简单。

### 3.6 工具链（五层之外）

- **Vitest**：和 Vite 同源的测试运行器，配置少。
- **React Testing Library**：从用户行为测试组件，不测实现细节。
- **Playwright**：端到端测试，真实浏览器。
- **React DevTools**：看组件树、props、state、重渲染原因。
- **Strict Mode**：开发环境故意双调用，帮你发现副作用问题；不是 bug。
- **Profiler**：定位慢渲染，先测量再优化。

## 4. 四条选型路径

| 场景 | 推荐 | 理由 |
| --- | --- | --- |
| 学习 / 小工具 / 单页 | Vite + React + CSS Modules | 零件最少，先把组件和 state 学透 |
| 内部后台 / 管理系统 | Vite + React Router + TanStack Query + Ant Design/MUI | CSR 足够，表单和表格生态成熟 |
| SEO / 内容 / 全栈产品 | Next.js App Router | SSR/SSG/RSC、路由和数据一体化 |
| 内容站 + 少量交互 | Astro + React islands | 默认零 JS，交互组件按需加载 |
| 移动端 | Expo / React Native | 复用 React 组件模型，输出原生 |

一个实用判断：**如果不需要 SEO 和服务端渲染，先别上 Next.js。** 用 Vite 把 React 核心、路由、请求、表单跑一遍，再决定要不要元框架。反过来，如果产品首页必须被搜索引擎收录、需要登录态 SSR 或 Server Actions，直接从 Next.js 开始更省事。

## 5. React 19 带来的生态变化

React 19 把一些「框架层」的能力往核心推了：

- **Server Components（RSC）**：组件可以在服务端运行，数据访问和 UI 放在一起，客户端只接收序列化结果。需要 Next.js 这类框架支持。
- **Actions**：表单提交、异步更新和 pending/error 状态可以用 `useActionState`、`useFormStatus`、`useOptimistic` 表达，少写一层手动的 loading state。
- **`use`**：在渲染中读取 Promise 或 Context，配合 Suspense 处理异步。
- **ref 作为 prop**：函数组件可以直接接收 `ref`，`forwardRef` 不再是所有场景的必需品。
- **React Compiler**：自动做 memo 化，减少手写 `useMemo`/`useCallback` 的压力；但理解 state 和渲染仍然重要，编译器不能替你设计状态结构。

对初学者来说，优先级不变：**先学 JSX、组件、props、state、事件、样式、列表、表单、副作用**，再学 RSC/Actions。核心没打牢，元框架只会把问题藏得更深。

## 6. React 和 Vue 的生态形状

先把形状说清楚，具体对比留到第 3 篇：

| 维度 | React | Vue |
| --- | --- | --- |
| 核心定位 | UI 库，路由/状态/构建由社区或元框架补 | 渐进式框架，官方提供 Router、Pinia |
| 组件写法 | JSX，逻辑和结构在 JS 里 | 单文件组件（SFC），template/script/style 分块 |
| 状态 | `useState`/Context/社区库 | `ref`/`reactive`/Pinia |
| 路由 | React Router 等 | Vue Router（官方） |
| 元框架 | Next.js、React Router、Astro | Nuxt |
| 选择成本 | 零件多，需要自己做决定 | 默认路径更明确，官方整合度高 |

这不是「谁更强」：React 的自由度高，代价是选型多；Vue 的默认路径清楚，代价是偏离官方方案时资料少。第 3 篇会用同一组维度做对比，重点看响应式模型、模板 vs JSX、状态管理、路由、样式、SSR 和学习/迁移成本。

## 7. 一条学习顺序

1. **核心**：JSX、组件、props、`useState`、事件、`className`/内联样式、列表与 `key`、表单。
2. **状态组织**：派生 state、拆分/提升 state、`useReducer`、Context。
3. **副作用**：`useEffect` 的依赖与清理、请求的 loading/error、避免用 effect 同步派生值。
4. **应用层**：React Router、TanStack Query、错误边界、代码分割。
5. **元框架**：Next.js App Router、RSC、Server Actions、缓存与部署。
6. **工程化**：TypeScript、测试、性能分析、CI。

不要按「生态清单」逐个学。每遇到一个问题，再引入解决它的那个零件：需要多页才装路由，需要缓存才装 Query，需要 SEO 才上 Next.js。这样每个依赖都有存在的理由。

## 8. 常见误区

1. **「React 是框架」**：核心是 UI 库；Next.js 才是框架。
2. **「必须用 Redux」**：局部 state 优先，服务端数据用 Query，真正复杂的跨组件状态才上状态库。
3. **「useEffect 用来同步所有东西」**：能算的值在渲染时算，effect 只处理外部系统（订阅、DOM、网络）。
4. **「Next.js 是 React 的升级版」**：它是带 SSR/RSC 取舍的框架，不是所有项目都适合。
5. **「CSS-in-JS 是唯一方案」**：CSS Modules、Tailwind、组件库都能上生产，看团队和场景。
6. **「依赖越多越专业」**：每多一个库，就多一份升级、调试和 bundle 成本。

## 9. 参考

- react.dev：[Start a New React Project](https://react.dev/learn/start-a-new-react-project)
- react.dev：[React 19](https://react.dev/blog/2024/12/05/react-19)
- react.dev：[Server Components](https://react.dev/reference/rsc/server-components)
- [Vite](https://vite.dev/)、[React Router](https://reactrouter.com/)、[TanStack Query](https://tanstack.com/query)
- [Next.js](https://nextjs.org/)、[Astro](https://astro.build/)、[Expo](https://expo.dev/)
- 实验代码（第 2 篇配套）：[labs/react-basics](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-basics)
