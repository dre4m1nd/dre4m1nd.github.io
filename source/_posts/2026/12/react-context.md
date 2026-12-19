---
title: React 入门 11：Context 换主题——不用一层层传 props，怎么只更新该更新的组件
date: 2026-12-17 20:30:00
description: 多层组件共用一个主题时，props 一层层往下传只会让中间层跟着重复渲染；React 的 createContext + useContext 让消费组件直接读值。用 React 19.3.1 + jsdom 实测：5 层 props 钻取切两次主题，5 个组件各渲染 3 次共 15 次；换 Context 后只切换时，中间 layout/toolbar/静态文本各 1 次，两个消费者各 3 次；value 内联对象时无关状态更新让消费者 1→3 次，useMemo 稳定后 1→1 次；切主题后子组件本地计数仍是 2，默认值读取为 light，严格 Hook 在 Provider 外抛错。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - Context
cover: /img/2026/12/react-context.jpg
---

> 这是「React 入门」专栏的第 11 篇，上一篇是 [UI 组件库测评](/2026/12/ui-libs/)。
>
> 页面里好几个地方都要用同一个主题（亮色/暗色），用 props 一层层传的话，中间不关心主题的布局组件也会被牵扯进来。这篇用 `createContext` + `useContext` 做一个最小主题切换，并且用 React 19 + jsdom 把它和 props 钻取放在一起数渲染次数。实验代码在 `labs/react-context`。

## 1. 结论先行

| 场景 | 写法 | 实测渲染次数 |
| --- | --- | --- |
| 5 层 props 钻取，切两次主题 | 每层都接收 `theme` / `onToggle` | 5 个组件各 3 次，共 **15 次** |
| 5 层里放 Context，切两次主题 | `createContext` + `useContext` | Provider 3 次；中间 layout / toolbar 各 **1 次**；两个消费者各 3 次 |
| Provider 有无关状态（tick），只改 tick 两次 | value 写成内联对象 | 消费者 1→3 次（**+2**） |
| 同上 | `useMemo` 稳定 value | 消费者 1→1 次（**+0**） |
| 切主题会不会重置子组件 state | 子组件计数到 2 后切主题 | 主题变 `dark`，计数仍是 **2** |
| 不包 Provider 直接读 | 默认 Context 值 / 严格 Hook | 默认值读到 `light`；严格 Hook 抛错「useTheme 必须在 ThemeProvider 内使用」 |

三句话：

1. **Context 解决的是「跨多层传值」**，不是所有状态的替代品；组件自己的状态还是用 `useState`。
2. **只有 `useContext` 的组件会订阅 Context**；不读 Context 的中间层不会因为 Context 变化而重渲染。
3. **Provider 的 `value` 要有稳定身份**：内联对象每次渲染都是新对象，无关状态一变，所有消费者都会跟着重渲染；用 `useMemo` 包一下，再配合稳定的函数。

## 2. 先看问题：props 一层层传

假设页面结构是 `Layout → Sidebar → Toolbar → ThemeButton`，主题状态在最外层：

```tsx
type Theme = 'light' | 'dark';

function Layout({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  return (
    <main>
      <Sidebar theme={theme} onToggle={onToggle} />
    </main>
  );
}

function Sidebar({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  return (
    <aside>
      <Toolbar theme={theme} onToggle={onToggle} />
    </aside>
  );
}
// Toolbar 和 ThemeButton 也得照抄这两个 prop
```

`Layout`、`Sidebar` 根本不需要知道主题是什么，它们只是「搬运工」。更直接的问题是渲染次数：主题 state 在根上，切换一次主题，根和整条链路都要重新渲染。

实验里的 `DrillRoot` 有 5 个组件（root / layout / sidebar / toolbar / button），点击切换两次主题，结果每个组件都渲染 3 次：初始 1 次 + 两次切换各 1 次，合计 **15 次**。

## 3. Context 的最小写法

Context 分三步：创建上下文、在祖先包 Provider、在需要的后代用 `useContext` 读取。

```tsx
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

type Theme = 'light' | 'dark';

interface ThemeValue {
  theme: Theme;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>('light');
  const toggle = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const value = useMemo<ThemeValue>(() => ({ theme, toggle }), [theme, toggle]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext);
  if (value === undefined) {
    throw new Error('useTheme 必须在 ThemeProvider 内使用');
  }
  return value;
}
```

消费端：

```tsx
function ThemeButton() {
  const { theme, toggle } = useTheme();
  return <button onClick={toggle}>主题：{theme}</button>;
}

function ThemeLabel() {
  const { theme } = useTheme();
  return <span>{theme}</span>;
}

function CtxLayout() {
  return (
    <section>
      <ThemeButton />
      <ThemeLabel />
      <p>不读 Context 的静态说明</p>
    </section>
  );
}

function App() {
  return (
    <ThemeProvider>
      <CtxLayout />
    </ThemeProvider>
  );
}
```

这里和 props 钻取最大的区别：`ThemeButton` 和 `ThemeLabel` 自己从 Context 拿值，中间的 `CtxLayout` 不需要接 `theme`，也不需要把 `onToggle` 往下传。

实测切换两次主题：Provider 因为自己持有 state，渲染 3 次；`CtxLayout` 和里面的静态文本只渲染 1 次；`ThemeButton`、`ThemeLabel` 因为读了 Context，各渲染 3 次。

> 注意：`React.memo` 包住消费组件也挡不住 Context 更新——只要它内部调用了 `useContext`，Context 值变了它就会重新渲染。`memo` 比较的是 props，不是 Context。

## 4. Provider 的 value 为什么要稳定

把 Provider 改成这样也能跑，但会多渲染：

```tsx
// 每次 Provider 渲染都会生成一个新对象
<ThemeContext.Provider value={{ theme, toggle }}>{children}</ThemeContext.Provider>
```

React 比较 Context 值用的是 `Object.is`。即使 `theme` 没变，只要 Provider 因为别的 state 重新渲染，内联的 `{ theme, toggle }` 就是一个新对象，所有消费者都会跟着重渲染。

实验里在 Provider 里加了一个无关的 `tick` state，点两次按钮只改 `tick`、不改主题：

- value 写内联对象：消费者渲染从 1 次涨到 3 次（+2）；
- value 用 `useMemo` 依赖 `[theme, toggle]`：消费者渲染 1 次到 1 次（+0）。

原始输出：

```text
内联对象：消费者渲染 1 -> 3 次（+2）
useMemo：消费者渲染 1 -> 1 次（+0）
```

除了 `value` 用 `useMemo`，里面的函数也要稳定：上面的 `toggle` 用 `useCallback` 包了一层，否则每次渲染都会生成新函数，`useMemo` 的依赖又会变。简单记法：

```tsx
const toggle = useCallback(() => {
  setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
}, []);

const value = useMemo(() => ({ theme, toggle }), [theme, toggle]);
```

如果确实需要在 Provider 里放很多会各自变化的值，与其把所有字段塞进一个 Context，不如按「变化频率」拆成两个 Context（例如主题值一个、更新函数一个）。初学者先把 `useMemo` 和 `useCallback` 用对就够解决大部分问题。

## 5. 切主题会不会重置子组件 state

不会。主题切换只是让 Provider 重新渲染并更新 Context 值，组件树没有换位置、也没有换 `key`，所以子组件自己的 state 会保留。

实验里有一个 `CounterPanel`，带自己的 `count` state 和 `+1` 按钮。先点两次 `+1` 把计数变成 2，再点主题按钮切到 `dark`，计数仍是 2：

```text
切换前计数=2，点击主题按钮后主题=dark，计数=2
```

这也是 `key` 的一个对照：如果给 `CounterPanel` 加上会变化的 `key`（例如 `key={theme}`），那切换主题时 React 会把它当成新组件，`count` 就回到 0 了。不要随便把 `key` 绑到主题这类状态上。

## 6. 默认值与「必须在 Provider 内使用」

`createContext(defaultValue)` 可以传默认值：

```tsx
const ThemeContext = createContext<Theme>('light');
```

如果组件外面没有任何 Provider，`useContext(ThemeContext)` 会返回 `'light'`，组件照常显示。这适合「没有 Provider 也能用的默认主题」；但如果主题必须由 Provider 提供，默认值会掩盖忘记包 Provider 的错误。

常见做法是默认值放 `undefined`，再用一个自定义 Hook 检查：

```tsx
const ThemeContext = createContext<Theme | undefined>(undefined);

export function useTheme(): Theme {
  const value = useContext(ThemeContext);
  if (value === undefined) {
    throw new Error('useTheme 必须在 ThemeProvider 内使用');
  }
  return value;
}
```

实验中不包 Provider 直接读：

```text
Provider 外读默认值: light
Provider 外读 StrictCtx: useTheme 必须在 ThemeProvider 内使用
```

## 7. 什么时候该用 Context，什么时候别用

先判断数据是不是「很多层、很多组件都要读」：

- **适合**：主题、当前登录用户、语言/国际化、路由上下文、表单上下文。
- **不合适**：只在父子之间传一层的 props（直接传更清楚）；高频变化的大对象（每次变化会让所有消费者重渲染，先考虑状态管理库或局部状态）；把 Context 当全局状态管理替代品。

一个务实的顺序是：先在父组件 `useState` → props 传；如果中间层超过两三层且只是搬运，再换成 Context；如果数据来自服务端、需要缓存/失效/重试，再考虑 [TanStack Query](/2026/12/tanstack-query/)。

## 8. 常见坑与 checklist

1. **value 写成内联对象**：Provider 每次渲染都创建新对象，消费者全部重渲染；用 `useMemo` 稳 value。
2. **Provider 里的方法每次新建**：`toggle` 用 `useCallback`，或把更新函数拆到单独 Context。
3. **忘了 `children` 包在 Provider 里**：要 `<ThemeProvider><App /></ThemeProvider>`，不是把 Provider 放在某个子组件里面。
4. **默认值太「宽容」**：必须由 Provider 提供的值，默认设 `undefined` 并加守卫，避免忘记包 Provider 时静默用错主题。
5. **以为 Context 能替代所有状态**：主题适合 Context；表单输入、弹窗开关这类通常留在组件自己或最近的父组件里。
6. **给子树加会变的 key**：`key={theme}` 会让子树重新挂载，本地 state 全部重置。
7. **Provider 放太靠下**：只有 Provider 的后代才能读到；把 Provider 放在真正共同祖先上。
8. **性能问题先看消费者**：打开 React DevTools 的 Components / Profiler，看是 Provider 在重渲染，还是消费者太多，或者只是 value 身份不稳定。

## 9. 实测环境

- Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。
- 脚本 `context-lab.ts` 用 TypeScript strict + `React.createElement`，Node 26 原生剥类型直接运行。
- props 钻取：5 个组件，点击切换主题两次，统计各组件渲染次数。
- Context：`ThemeProvider` 用 `useState` 持有 `theme`，`toggle` 用 `useCallback`，`value` 用 `useMemo`；分别统计 Provider、中间层、两个消费者、静态文本的渲染次数。
- value 身份：Provider 里额外放一个 `tick` state，分别用内联对象和 `useMemo` 版本，只改 `tick` 两次，统计消费者渲染次数。
- 默认值/守卫：不包 Provider 分别渲染读取默认值的组件和调用严格 Hook 的组件（后者由类组件 ErrorBoundary 接住）。
- 这不是性能 benchmark；渲染次数来自开发模式下的组件函数调用计数，结论针对行为和结构。
- 脚本、依赖和原始输出：[labs/react-context](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-context)

## 10. 重点总结

- **props 钻取**：主题沿 5 层传，切两次主题 5 个组件各渲染 3 次（共 15 次）；中间层被迫接收不关心的 prop。
- **Context**：`createContext` 建上下文，`<ThemeContext.Provider value={...}>` 提供值，`useContext` 读取；本实验中 Provider 渲染 3 次时，中间层和静态文本仍只有 1 次，两个消费者各 3 次。
- **value 身份**：内联对象让无关状态更新也触发消费者重渲染（1→3 次，+2）；`useMemo` 稳定 value 后（1→1 次，+0）。配套稳定 `toggle` 函数（`useCallback`）。
- **state 保留**：切主题不重新挂载子树，子组件本地计数 2 切完还是 2；别用 `key={theme}` 让子树重建。
- **守卫**：默认值 `'light'` 可在 Provider 外使用；需要强制 Provider 时，默认 `undefined` + 自定义 `useTheme` 抛错。
- **选型**：主题/用户/语言这类跨层共享用 Context；局部状态别搬进全局，服务端状态交给 TanStack Query。

## 11. 参考

- [React 官方文档：Passing Data Deeply with Context](https://react.dev/learn/passing-data-deeply-with-context)
- [React 官方文档：useContext](https://react.dev/reference/react/useContext)
- [React 官方文档：createContext](https://react.dev/reference/react/createContext)
- [React 官方文档：useMemo](https://react.dev/reference/react/useMemo)
- [React 官方文档：useCallback](https://react.dev/reference/react/useCallback)
- 本站：[React 入门 05：常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)
- 本站：[React 入门 10：UI 组件库测评](/2026/12/ui-libs/)
- 实验代码与原始输出：[labs/react-context](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-context)
