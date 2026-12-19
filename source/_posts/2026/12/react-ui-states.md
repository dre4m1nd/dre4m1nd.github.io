---
title: React 入门 13：加载中、出错、没数据——三种页面状态怎么写才不漏
date: 2026-12-19 20:30:00
description: 加载中、出错、没数据、成功是四种互斥状态，用多个布尔开关很容易让「加载中」和「暂无数据」同时出现。这篇用一个 status 联合类型写四态页面，再用 Error Boundary 接住渲染错误、用 Suspense + React.lazy 处理代码分割等待。React 19.3.1 + jsdom 实测：布尔写法在 loading + 空数组时同时显示 2 条提示；Error Boundary 接住渲染错误、componentDidCatch 1 次、点重试恢复；点击事件里的错误 boundary 不出现（window error 1 次）；lazy 挂载瞬间显示 fallback、70ms 后内容就绪，失败时由 ErrorBoundary 在 60ms 后显示「chunk 下载失败」。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - ErrorBoundary
cover: /img/2026/12/react-ui-states.jpg
---

> 这是「React 入门」专栏的第 13 篇，上一篇是 [useRef 的三个日常用途](/2026/12/react-refs/)。
>
> 一个页面最常见的问题不是接口挂了，而是接口还没回来、接口报错、接口回来但是空数组，这三种情况在界面上串台。这篇先把「加载中 / 出错 / 没数据 / 成功」收进一个互斥的 `status`，再补上 Error Boundary（接渲染错误）和 Suspense（等懒加载组件）。React 19 + jsdom 实测，代码在 `labs/react-ui-states`。

## 1. 结论先行

| 问题 | 做法 | 实测结果 |
| --- | --- | --- |
| 加载中与空数据同时显示 | 多个布尔开关，空数组也渲染空态 | loading + 空数组时同时出现 **2 条**提示 |
| 一次只显示一种状态 | 一个 `LoadState` 联合类型 + `switch (state.status)` | loading / error / empty / success 分别只显示对应内容 |
| 组件渲染抛错 | `ErrorBoundary`（类组件） | fallback 出现，`componentDidCatch` 调用 **1 次**；点重试后恢复正常 |
| 点击事件里抛错 | Error Boundary **接不住** | fallback 未出现；window error 捕获 1 次，console.error 1 条 |
| 懒加载模块等待 | `React.lazy` + `<Suspense fallback>` | 挂载瞬间 fallback=true、内容=false；70ms 后 fallback 消失、内容出现 |
| 懒加载模块下载失败 | Error Boundary 包在 Suspense 外层 | 挂载瞬间 fallback；60ms 后 boundary 显示「chunk 下载失败」 |

三句话：

1. **状态互斥就用联合类型**：`status: 'loading' | 'error' | 'empty' | 'success'`，一个 `switch` 渲染一种界面，比五六个布尔值可靠。
2. **Error Boundary 只接渲染期间的错误**：渲染、生命周期、构造函数里的异常会进 fallback；事件处理、异步回调、setTimeout 里的错误要自己 `try/catch` 或放到错误状态里。
3. **Suspense 只负责「等」，不负责「错」**：懒加载组件等待时显示 fallback；加载失败变成错误，需要外层用 Error Boundary 接住。

## 2. 为什么布尔开关会乱

先看一个非常常见的写法：

```tsx
const [isLoading, setIsLoading] = useState(false);
const [isError, setIsError] = useState(false);
const [items, setItems] = useState<string[]>([]);

return (
  <>
    {isLoading && <p>加载中…</p>}
    {isError && <p>加载失败</p>}
    {items.length === 0 && <p>暂无数据</p>}
  </>
);
```

问题在于 `isLoading` 为 `true` 时，`items` 往往还是初始的空数组 `[]`，于是「加载中…」和「暂无数据」同时出现。实验里把 loading 和空数组放一起，确实出现了两条提示：

```text
布尔写法（loading + 空数组）同时出现的提示: 2 条 -> wrong-loading, wrong-empty-2
```

即使你小心翼翼写成 `{!isLoading && !isError && items.length === 0 && ...}`，也只是把互斥关系埋在条件里：以后加一个「正在刷新」「没有权限」状态，很容易漏掉某个组合，出现两个提示或什么都不显示。

## 3. 用联合类型把状态变成互斥的

把页面状态收成一个字段：

```tsx
type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'empty' }
  | { status: 'success'; items: string[] };
```

这四种状态天然只能选一个：处于 `loading` 时不可能同时是 `empty`；`success` 里的 `items` 约定为非空数组（空数组归到 `empty` 分支）。渲染时直接 `switch`：

```tsx
function StateView({
  state,
  onRetry,
}: {
  state: LoadState;
  onRetry: () => void;
}) {
  switch (state.status) {
    case 'loading':
      return <p>加载中…</p>;
    case 'error':
      return (
        <div>
          <p>加载失败：{state.message}</p>
          <button onClick={onRetry}>重试</button>
        </div>
      );
    case 'empty':
      return <p>暂无数据</p>;
    case 'success':
      return (
        <ul>
          {state.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      );
  }
}
```

这样 TypeScript 还会在 `switch` 的每个分支里把 `state` 收窄：`error` 分支里才能读 `message`，`success` 分支里才能读 `items`，写错字段直接在编辑器里报错。

实验里点击按钮依次切换到四个状态，页面分别显示：

```text
loading: "加载中…", 有列表=false
error: "加载失败：网络超时", 有重试按钮=true
empty: "暂无数据"
success: "AB"
```

## 4. 请求函数负责把结果归类

页面组件不需要自己判断「空数组算空还是算成功」，在请求函数里就分好类：

```tsx
async function loadItems(): Promise<LoadState> {
  try {
    const response = await fetch('/api/items');
    if (!response.ok) {
      return { status: 'error', message: `HTTP ${response.status}` };
    }
    const items = (await response.json()) as string[];
    return items.length === 0
      ? { status: 'empty' }
      : { status: 'success', items };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : '未知错误',
    };
  }
}
```

组件里：

```tsx
function ItemsPage() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadItems().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  };

  return (
    <div>
      <StateView state={state} onRetry={retry} />
      {state.status === 'success' && (
        <button onClick={retry}>刷新</button>
      )}
    </div>
  );
}
```

几个细节：

- **一开始就是 `loading`**：`useState<LoadState>({ status: 'loading' })`，不要在首次请求发出前先显示「暂无数据」。
- **`fetch` 不会因为 `4xx/5xx` 自己 reject**：要检查 `response.ok`，否则 404 的响应体可能被当成数据；`try/catch` 主要接网络错误和 JSON 解析错误。
- **`cancelled` 标记**：组件卸载或再次请求时忽略旧响应，避免旧结果覆盖新结果；在 `useEffect` 的 cleanup 里置 `true`。
- **重试**：先把状态设回 `loading`，再递增 `attempt` 触发 effect；不要保留错误文案和旧数据。
- **刷新旧数据**：如果希望刷新时继续显示旧列表（不闪成「加载中」），可以把状态扩展成 `{ status: 'success'; items: string[]; isRefreshing: boolean }`，或者交给 [TanStack Query](/2026/12/tanstack-query/) 处理缓存与后台刷新。

## 5. 出错：Error Boundary 接住渲染错误

上面处理的是「请求失败」，通过 `status: 'error'` 渲染错误文案。还有一类错误是**组件渲染时直接抛异常**：比如数据字段不符合预期，访问了 `undefined.name`。这种情况下组件根本渲染不出错误文案，需要 Error Boundary 来兜底。

React 的错误边界目前需要写成类组件：

```tsx
import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface Props {
  children?: ReactNode;
  onRetry?: () => void;
}

interface State {
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 这里可以上报错误日志
    console.error(error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div>
          <p>页面出错了：{this.state.error.message}</p>
          {this.props.onRetry && (
            <button onClick={this.props.onRetry}>重试</button>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
```

怎么使用并支持重试？常用做法是给 ErrorBoundary 一个 `key`，重试时更新 `key`，让边界和子树一起重新挂载：

```tsx
function Recoverable() {
  const [attempt, setAttempt] = useState(0);
  const [shouldThrow, setShouldThrow] = useState(true);

  return (
    <ErrorBoundary
      key={attempt}
      onRetry={() => {
        setShouldThrow(false);
        setAttempt((n) => n + 1);
      }}
    >
      {shouldThrow ? <Boom /> : <p>已恢复正常</p>}
    </ErrorBoundary>
  );
}
```

实验里 `Boom` 渲染时直接 `throw new Error('渲染炸了')`：

```text
fallback 可见=true, 文案="页面出错了：渲染炸了重试"
componentDidCatch 调用: 1 次（渲染炸了 / at Boom (...)
点击重试后: "已恢复正常", fallback 消失=true
期间 console.error: 1 条（React 开发模式会打印错误堆栈）
```

注意 `key` 重挂载的代价：整棵子树会重新创建，子组件本地 state 会丢失。如果只是想重新尝试渲染同一份数据，也可以用「重置边界 state」的方式（在回调里调用边界的 `reset` 方法），但对初学者来说 `key` 最简单可靠。

### 5.1. Error Boundary 接不住什么

实验专门测了点击事件里抛错：

```tsx
function EventBoom() {
  return (
    <button onClick={() => {
      throw new Error('点击炸了');
    }}>
      点我炸
    </button>
  );
}
```

把它放在 ErrorBoundary 里点击，结果：

```text
Error Boundary fallback 出现=false（应为 false）
捕获到的错误: window error=1, console.error=1
```

也就是说，事件处理函数里的异常不会触发 `getDerivedStateFromError`，页面不会切到 fallback，错误会冒泡到浏览器（实验里被 window error 和 console 捕获）。类似地，`setTimeout`、Promise 回调、`useEffect` 里的异步错误，Error Boundary 也接不住。

处理方式：

- **事件处理**：用 `try/catch` 包住可能抛错的代码，把错误转成状态或提示；或者把错误交给表单 library / 全局错误提示。
- **异步请求**：像第 3 节那样在 `loadItems` 里 `try/catch`，返回 `{ status: 'error' }`，不要让 Promise reject 到无人处理。
- **Effect 里的异步**：在 `useEffect` 内用 `try/catch`，或用可取消的请求；不要依赖 Error Boundary 接。
- **最外层兜底**：在应用根节点包一层 ErrorBoundary，防止某个页面模块渲染崩溃导致整页空白。React 19 的 `createRoot(container, { onUncaughtError })` 也可以监听未捕获的根错误，但它只是通知，不能像 Error Boundary 那样渲染 fallback UI。

## 6. 等待：Suspense 和 React.lazy

如果页面用了路由级或组件级代码分割，懒加载模块的文件还没下载完时，组件代码本身都还没到，不能用普通的 `if (loading)` 渲染——因为这时组件函数还没加载。React 提供 `<Suspense>`：子树里某个组件「挂起」等待时，先显示 `fallback`。

```tsx
import { lazy, Suspense } from 'react';

const LazyPanel = lazy(() => import('./Panel'));

function App() {
  return (
    <Suspense fallback={<p>加载中…</p>}>
      <LazyPanel />
    </Suspense>
  );
}
```

`React.lazy` 接收一个返回 Promise 的函数，Promise resolve 出的模块必须有 `default` 导出（你的组件）。真实项目里 `import('./Panel')` 会由打包器拆成单独 chunk；实验里用延时 Promise 模拟下载：

```tsx
const LazyPanel = lazy(async () => {
  await sleep(40);
  return { default: Panel };
});
```

实测：

```text
挂载瞬间: fallback=true, 内容=false
70ms 后: fallback=false, 内容="懒加载面板已就绪"
```

注意第一行：首次渲染时 `LazyPanel` 还没加载完，Suspense 显示 fallback；等模块就绪后 React 重新渲染出真实内容并移除 fallback。

### 6.1. 懒加载失败：Suspense 不接错误

如果 chunk 下载失败，`lazy` 返回的 Promise reject，这个异常会作为渲染错误抛出，Suspense 会把它继续往上抛，需要 Error Boundary 接住：

```tsx
<ErrorBoundary>
  <Suspense fallback={<p>加载中…</p>}>
    <LazyPanel />
  </Suspense>
</ErrorBoundary>
```

实验里让 Promise 延时 30ms 后 reject `new Error('chunk 下载失败')`：

```text
挂载瞬间 fallback=true
60ms 后由 ErrorBoundary 接住: "页面出错了：chunk 下载失败"
期间 console.error: 1 条
```

顺序上 **Error Boundary 放在 Suspense 外层**：等待时显示 Suspense fallback，失败时由外层 Error Boundary 显示错误 fallback。

## 7. 把三层拼在一起

一个页面骨架大致是这样：

```tsx
function Page() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<p>页面加载中…</p>}>
        <ItemsPage />
      </Suspense>
    </ErrorBoundary>
  );
}
```

- **页面代码还没下载**：`Suspense` 的 fallback。
- **页面代码下载失败 / 渲染抛错**：`ErrorBoundary` 的 fallback。
- **接口请求中 / 接口出错 / 空数据 / 有数据**：`ItemsPage` 的 `LoadState` 四态。

正常接口请求不需要 Suspense——`fetch` 在 `useEffect` 里不会 suspense；`LoadState` 足够。Suspense 主要解决「组件代码/资源还没就绪」。如果使用了支持 Suspense 的数据获取方案（如 React Query 的 `useSuspenseQuery`），也可以把请求的 loading 交给 Suspense，但那是后面的内容。

## 8. 常见坑与 checklist

1. **用多个布尔值表示互斥状态**：loading + 空数组时同时显示「加载中」和「暂无数据」；用 `status` 联合类型。
2. **`success` 里放空数组**：把空数组归到 `empty` 分支，`success` 约定为非空；否则列表组件又要判断一次。
3. **把 `fetch` 的 4xx/5xx 当成功**：`fetch` 只在网络层失败时 reject，记得判断 `response.ok`。
4. **旧请求覆盖新请求**：用 `cancelled` 标记 / `AbortController`，避免卸载后 setState 或旧响应覆盖新状态。
5. **把事件处理错误交给 Error Boundary**：接不住；事件处理里 `try/catch` 或转成错误状态。
6. **Error Boundary 包得太小或放错位置**：要包住会抛错的组件，并且在 Suspense 外层；最小外层兜底至少覆盖路由页面。
7. **Error Boundary 重试时忘了重置边界**：用 `key` 重挂载或调用 reset；重挂载会丢失子树本地 state。
8. **懒加载组件没有 `default` 导出**：`lazy(() => import('./X'))` 要求模块有 `export default`。
9. **Suspense fallback 写一个永远不会出现的加载状态**：加载很快时 fallback 可能一闪而过，需要延迟显示/防闪烁的话再加逻辑，不要把「没看到 fallback」当成没加载。
10. **空数据当错误**：空数组是正常业务状态，显示「暂无数据」和引导操作，不是报错页。

## 9. 实测环境

- Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。
- 脚本 `ui-states-lab.ts` 用 TypeScript strict + `React.createElement`，Node 26 原生剥类型直接运行。
- 四态：用联合类型 + `switch` 分别渲染四个状态；布尔对照组在 `isLoading=true`、`items=[]` 下统计同时出现的提示元素。
- Error Boundary：类组件实现 `getDerivedStateFromError` + `componentDidCatch`，渲染阶段抛 `Error('渲染炸了')`，点击重试用 `key` 重挂载；另外测试点击事件处理器抛错，观察 fallback 是否出现以及 window error / console.error 次数。
- Suspense：`lazy(async () => ...)` 模拟 40ms 加载成功、30ms 后 reject 失败；分别在挂载瞬间和延时后检查 fallback 与内容节点。
- 这是开发模式下的行为记录；React 的错误日志输出在生产构建会减少。不是浏览器性能 benchmark。
- 脚本、依赖和原始输出：[labs/react-ui-states](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-ui-states)

## 10. 重点总结

- **四态用一个联合类型**：`loading` / `error` / `empty` / `success` 互斥，`switch` 分别渲染；布尔写法会在 loading + 空数组时同时出现 2 条提示。
- **请求函数归类**：`response.ok` 判错，空数组进 `empty`，成功进 `success`，网络/解析异常进 `error`；effect 里用 `cancelled` 标记避免旧响应覆盖。
- **Error Boundary 管渲染错误**：`getDerivedStateFromError` + `componentDidCatch`，fallback 显示错误文案，重试用 `key` 重置；实测接住渲染错误并恢复。
- **Error Boundary 接不住事件和异步错误**：点击处理器抛错时 fallback=false，window error 1 次；这些地方自己 `try/catch` 或转成 `status: 'error'`。
- **Suspense 管等待**：`React.lazy` 加载中显示 fallback，成功后移除；懒加载失败需要外层 Error Boundary 接住（实测 60ms 后显示「chunk 下载失败」）。
- **组合顺序**：`ErrorBoundary` 包 `Suspense`，页面内部再处理请求四态；正常请求不需要 Suspense。

## 11. 参考

- [React 官方文档：Conditional Rendering](https://react.dev/learn/conditional-rendering)
- [React 官方文档：Catching Errors with an Error Boundary](https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary)
- [React 官方文档：Suspense](https://react.dev/reference/react/Suspense)
- [React 官方文档：lazy](https://react.dev/reference/react/lazy)
- [React 官方文档：createRoot（onUncaughtError）](https://react.dev/reference/react-dom/client/createRoot)
- 本站：[React 入门 07：路由、嵌套路由、loader 与 hydrate](/2026/12/react-basics-06/)
- 本站：[React 入门 09：TanStack Query](/2026/12/tanstack-query/)
- 实验代码与原始输出：[labs/react-ui-states](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-ui-states)
