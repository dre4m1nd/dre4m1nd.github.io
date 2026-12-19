---
title: React 入门 12：useRef 的三个日常用途——聚焦、滚动、存定时器
date: 2026-12-18 20:30:00
description: useRef 返回一个跨渲染保留的可变盒子，改 .current 不会触发重渲染，所以它适合做 DOM 引用、跨渲染保存定时器，以及记住上一次的值。React 19.3.1 + jsdom 实测：聚焦输入框渲染次数 1→1；消息从 1 条加到 3 条，scrollIntoView 调用 3 次；存定时器 useRef 版渲染 1→1→2，useState 版 1→2→3；卸载清理后到期回调 0 次；usePrevious 显示 (空)→A → A→B → B→C；useRef(++initCalls) 渲染 3 次执行 3 次但 ref.current 始终是 1。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - Hooks
cover: /img/2026/12/react-refs.jpg
---

> 这是「React 入门」专栏的第 12 篇，上一篇是 [Context 换主题](/2026/12/react-context/)。
>
> `useRef` 经常被当成「拿 DOM 的 Hook」，其实它本身只是一个**跨渲染保留、改了不触发渲染的可变盒子**。这篇只讲三个日常场景：聚焦输入框、滚动到底部、存定时器；再顺手用它实现 `usePrevious`。每个场景都配了 React 19 + jsdom 的实测。代码在 `labs/react-refs`。

## 1. 结论先行

| 用途 | 存什么 | 改 `.current` 会重渲染吗 | 实测结果 |
| --- | --- | --- | --- |
| 聚焦输入框 | `<input>` DOM 节点 | 不会 | 挂载后自动聚焦、失焦后点按钮重新聚焦；组件渲染 1→1 次 |
| 滚动到底部 | 列表末尾的 `<div>` | 不会 | 消息 1→3 条，`scrollIntoView` 调用 3 次，参数 `{ behavior: "smooth", block: "end" }` |
| 存定时器 | 定时器 id | 不会 | useRef 版渲染 1→1→2；useState 版 1→2→3；卸载后到期回调 0 次 |
| 上一次的值 | 上一次的 `value` | 不会 | `(空)→A`、`A→B`、`B→C`，渲染 3 次 |

三条规则：

1. **要显示在界面上的数据放 `useState`**；`useRef` 改了 `.current` React 不会重新渲染。
2. **`useRef` 的值跨渲染保留**，但组件卸载后就没了；定时器要在卸载清理里 `clearTimeout`。
3. **`useRef(初始值)` 的初始值表达式每次渲染都会执行**；它只在第一次渲染时被采用，别把昂贵计算直接写进去。

## 2. useRef 到底是什么

```tsx
const countRef = useRef(0);
```

`useRef(0)` 返回一个对象 `{ current: 0 }`。它有两个特点：

- 每次组件重新渲染，返回的是**同一个对象**（不像普通局部变量每次渲染都重新创建）；
- 修改 `countRef.current += 1` **不会触发重新渲染**（不像 `useState` 的 `setState`）。

所以它像一个挂在组件实例上的小抽屉：往里面放 DOM 节点、定时器 id、上一次的值，都行，但抽屉里的东西变化不会自动通知 React 刷新界面。

和 `useState` 的对比：

```tsx
const [count, setCount] = useState(0); // 改值 → 触发渲染 → 界面更新
const ref = useRef(0);                 // 改 ref.current → 不渲染 → 界面不变
```

## 3. 用途一：聚焦输入框

最常见的场景：弹窗打开时自动聚焦搜索框，或者点按钮把焦点移回输入框。

```tsx
import { useEffect, useRef } from 'react';

function SearchBox() {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div>
      <input ref={inputRef} placeholder="搜索" />
      <button onClick={() => inputRef.current?.focus()}>
        重新聚焦
      </button>
    </div>
  );
}
```

要点：

- `<input ref={inputRef} />` 会在渲染提交后把真实 DOM 节点写进 `inputRef.current`，所以在 `useEffect` 和事件处理里可以安全使用。
- 渲染期间 `inputRef.current` 可能还是 `null`，写 `inputRef.current?.focus()` 防止空指针；不要在渲染函数体里直接调用 `focus()`。
- 聚焦是 DOM 命令，不需要改 state，因此不会引起重渲染。

实测：挂载后 `useEffect` 自动聚焦，`document.activeElement` 是输入框；手动调用 `blur()` 让它失焦后，点击「重新聚焦」按钮，`document.activeElement` 又变回输入框，而组件始终只渲染了 1 次。

```text
挂载后自动聚焦: true（useEffect 里 inputRef.current.focus()）
手动失焦后: false，点击按钮后: true
组件渲染次数: 1 -> 1（聚焦不触发重渲染）
```

如果只是让输入框一出现就聚焦，也可以直接写 `<input autoFocus />`，但需要按条件聚焦、或者要聚焦到别的元素时，还是得用 ref。

## 4. 用途二：滚动到底部

聊天、日志、消息列表里，每次新增一条消息就滚到底部。做法是在列表末尾放一个空的「锚点」元素，用 ref 指向它，然后在消息数量变化后调用 `scrollIntoView`：

```tsx
function MessageList() {
  const [messages, setMessages] = useState(['第一条']);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  return (
    <div>
      <ul>
        {messages.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
      <div ref={bottomRef} />
      <button onClick={() => setMessages((prev) => [...prev, `第${prev.length + 1}条`])}>
        加一条
      </button>
    </div>
  );
}
```

- 锚点 `div` 放在列表最后，`scrollIntoView({ block: 'end' })` 会把它滚到可视区域底部。
- 依赖数组写 `[messages.length]`：条数变了才滚；如果写整个 `messages`，每次数组引用变化也会执行（这里本来就每次新增才变，但表达意图不如 `length` 明确）。
- 如果要在「首次挂载时不滚动、后续才滚动」，可以加一个 `isFirstRender` 的 ref 跳过；这是 `useRef` 的另一个常见用法。

实测：挂载时调用 1 次 `scrollIntoView`；点两次「加一条」后消息从 1 条变 3 条，`scrollIntoView` 总共调用 3 次，最后一次参数是：

```json
{ "behavior": "smooth", "block": "end" }
```

> jsdom 没有实现 `scrollIntoView`，实验里在 `HTMLElement.prototype` 上放了一个记录参数的桩函数；真实浏览器里是原生行为。

## 5. 用途三：存定时器

输入防抖、轮播、倒计时都需要定时器。组件里常见的错误是：把定时器 id 放进 `useState`，于是「记录定时器」本身又触发一次渲染；或者忘了在卸载时清理，组件没了定时器还在跑。

先看 `useRef` 版本：

```tsx
function RefTimer() {
  const timerRef = useRef<number | null>(null);
  const [status, setStatus] = useState('idle');

  const start = () => {
    window.clearTimeout(timerRef.current ?? undefined);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setStatus('done');
    }, 50);
  };

  useEffect(() => () => {
    window.clearTimeout(timerRef.current ?? undefined);
  }, []);

  return (
    <div>
      <span>{status}</span>
      <button onClick={start}>开始 50ms 定时器</button>
    </div>
  );
}
```

为什么用 ref 存 id：

- `setTimeout` 的返回值（在浏览器里是数字，Node 里是 `Timeout` 对象）只在清理时需要，不需要显示到界面；
- 放进 `useState` 会多一次渲染：`setTimerId` 让组件渲染一次，定时器到期再 `setStatus` 渲染一次；
- 放进 `useRef`，设置 id 不渲染，只有真正需要改状态（`setStatus('done')`）时才渲染一次。

实验实测（50ms 定时器）：

```text
useRef 版渲染次数: 初始 1 -> 点击后 1 -> 定时到期 2
useRef 版到期回调触发: 1 次，状态=done
useState 版渲染次数: 初始 1 -> 点击后 2 -> 定时到期 3
useState 版状态=done
清理验证：卸载后等待 80ms，到期回调触发 0 次（应为 0）
```

最后一行验证了卸载清理：点击开始后立刻卸载组件，再等 80ms，定时器回调没有触发（外部计数器为 0）。如果没写清理，回调照常触发，可能会在组件卸载后调用 `setState`，或者对已经关闭的组件做别的事情。

> 浏览器项目里通常用 `window.setTimeout` / `window.clearTimeout`，类型是 `number`；Node 环境的脚本里是 `NodeJS.Timeout`。项目里统一用 `setTimeout` 也可以，声明类型时用 `ReturnType<typeof setTimeout>` 或项目约定的类型即可。

## 6. 扩展：用 useRef 记「上一次的值」

有时候渲染「从 A 改成 B」时需要知道上一次是什么。用 `useRef` + `useEffect` 写一个通用 Hook：

```tsx
function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);

  useEffect(() => {
    ref.current = value;
  });

  return ref.current;
}
```

注意顺序：组件函数先返回 `ref.current`（此时还是上一次的值），提交后 `useEffect` 才把新的 `value` 写进 `ref.current`。下一次渲染时读到的就是「上一次」了。

```tsx
function PrevDemo() {
  const [value, setValue] = useState('A');
  const previous = usePrevious(value);
  return (
    <div>
      <span>{`${previous ?? '(空)'} -> ${value}`}</span>
      <button onClick={() => setValue((v) => (v === 'A' ? 'B' : 'C'))}>改值</button>
    </div>
  );
}
```

实测输出：

```text
初始: (空) -> A；改一次: A -> B；再改一次: B -> C；渲染 3 次
```

`useEffect` 不写依赖数组，表示每次渲染提交后都同步一次 `ref.current`；这里不涉及订阅，开销很小。如果只是想在事件处理里读最新值，也可以直接用 `useRef` 手动保存，但 `usePrevious` 这种「渲染时读上一次」的场景，`ref` + `useEffect` 最直观。

## 7. 两个容易踩的坑

### 7.1. `useRef(expensive())` 的参数每次渲染都会求值

很多人以为 `useRef` 的第一个参数只在初次渲染时执行，写成：

```tsx
const ref = useRef(++initCalls); // 每次渲染都会执行 ++initCalls！
```

实际上参数就是一个普通表达式，每次渲染都会计算一遍，只是第一次渲染之后 React 会忽略这个新值，保留原来的 `ref.current`。实验里组件渲染 3 次，`++initCalls` 也执行了 3 次，但 `ref.current` 始终是 1：

```text
useRef(++initCalls)：渲染 3 次，初始化表达式执行 3 次，ref=1
```

如果初始化确实很昂贵，用 `useState` 的惰性初始化（只执行一次）：

```tsx
const [data] = useState(() => buildExpensiveData());
```

`useRef` 没有惰性初始化参数；需要的时候可以先用 `useRef<Result | null>(null)` 占位，在 `useEffect` 或事件处理里再创建，或者把昂贵对象放到组件外部 / 模块级只创建一次。不要在渲染期间做重计算或写 ref。

### 7.2. 改了 `ref.current` 界面不会更新

```tsx
const [count, setCount] = useState(0);
const countRef = useRef(0);

// 界面显示的 count 不会变
countRef.current += 1;

// 界面显示的 count 才会变
setCount((c) => c + 1);
```

如果值要显示在 JSX 里，它应该放在 state。`ref` 适合「不需要显示，但需要跨渲染记住」的东西：DOM 节点、定时器 id、订阅句柄、上一次的值、是否首次渲染的标记。

## 8. checklist：什么时候用 ref

1. **拿 DOM 节点**：聚焦、滚动、测量尺寸、播放/暂停视频，用 `ref`。
2. **存不需要显示的值**：定时器 id、WebSocket/事件订阅、上一次的值，用 `useRef`。
3. **要显示在页面上的数据**：用 `useState`，别用 `ref.current` 直接改。
4. **定时器/订阅要清理**：在 `useEffect` 返回的清理函数里做 `clearTimeout`、`clearInterval`、取消订阅。
5. **`useRef(expr)` 的 expr 别做重活**：每次渲染都会执行；需要惰性初始化用 `useState(() => ...)`。
6. **不要依赖 ref 初始值在渲染中变化**：初始化只采用第一次的值；后续要更新在 effect/事件里改 `.current`。

## 9. 实测环境

- Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。
- 脚本 `refs-lab.ts` 用 TypeScript strict + `React.createElement`，Node 26 原生剥类型直接运行。
- 聚焦/滚动/定时器/usePrevious/初始化实验都在 jsdom 里挂载真实 React 组件，用 DOM 事件点击按钮；`scrollIntoView` 用桩函数记录调用次数和参数。
- 定时器实验用 50ms 延迟、点击 70ms 后检查状态、卸载后等待 80ms 验证清理；渲染次数为开发模式下的组件函数调用计数。
- 这不是浏览器性能 benchmark；结论针对 API 行为和渲染次数。
- 脚本、依赖和原始输出：[labs/react-refs](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-refs)

## 10. 重点总结

- **`useRef` 是跨渲染保留的可变盒子**：改变 `.current` 不触发重渲染；要显示的数据用 `useState`。
- **聚焦**：`inputRef` + `useEffect` 自动聚焦，按钮里 `inputRef.current?.focus()`；实测渲染 1→1 次。
- **滚动**：末尾放锚点 `div`，`bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })`；消息 1→3 条调用 3 次。
- **定时器**：`useRef` 存 id，渲染 1→1→2 次（useState 版 1→2→3 次）；组件卸载清理后，等待 80ms 回调 0 次。
- **上一次的值**：`usePrevious` 用 `useRef` + `useEffect`，显示 `(空)→A → A→B → B→C`。
- **坑**：`useRef(++initCalls)` 每次渲染都会求值（渲染 3 次执行 3 次，`ref.current` 仍为 1）；界面要更新的值不要只改 ref。

## 11. 参考

- [React 官方文档：Referencing Values with Refs](https://react.dev/learn/referencing-values-with-refs)
- [React 官方文档：useRef](https://react.dev/reference/react/useRef)
- [React 官方文档：useEffect](https://react.dev/reference/react/useEffect)
- [React 官方文档：Manipulating the DOM with Refs](https://react.dev/learn/manipulating-the-dom-with-refs)
- 本站：[React 入门 05：常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)
- 本站：[React 入门 11：Context 换主题](/2026/12/react-context/)
- 实验代码与原始输出：[labs/react-refs](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-refs)
