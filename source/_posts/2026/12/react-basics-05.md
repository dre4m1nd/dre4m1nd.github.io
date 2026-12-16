---
title: React 入门 05：常用 Hook 全解与自定义 Hook——从 useEffect 的清理到 useDebounce
date: 2026-12-12 18:57:59
description: Hook 不是生命周期别名，而是从组件里抽取状态逻辑的机制。这篇按用途拆 useState/useReducer、useEffect/useLayoutEffect、useContext、useRef、useMemo/useCallback、useTransition/useDeferredValue、useId/useSyncExternalStore，再讲 useEffectEvent 与 React 19 的 Actions。自定义 Hook 部分给 useToggle、useDebounce、useLocalStorage、useFetch、useInterval 的完整代码。React 19 + jsdom 实测：effect 挂载子→父、清理父→子；内联对象依赖 effect 跑 3 次，useMemo 稳定后 1 次；stale closure 连调两次只 +1，函数式更新 +2；useRef 改两次不渲染；Context value 内联消费者渲染 2 次，useMemo + memo 后 1 次；useId 唯一且稳定。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - Hooks
cover: /img/2026/12/react-hooks.jpg
---

> 这是「React 入门」专栏的第 5 篇，上一篇是 [组件封装与 props](/2026/12/react-basics-04/)。Hook 不是「函数式组件的生命周期 API」，而是从组件里抽取可复用状态逻辑的机制：它让函数组件拥有 state、context、ref 和副作用，也让逻辑可以脱离组件复用。
>
> 这篇先按用途把常用 Hook 拆开，再讲自定义 Hook 的规则和五个例子。每个容易写错的点都配了 React 19 + jsdom 的实测：effect 的挂载/清理顺序、对象依赖、闭包、ref、Context、useId、useLayoutEffect、useDebounce/useLocalStorage。

## 1. 结论先行

| 类别 | Hook | 一句话 |
| --- | --- | --- |
| 状态 | `useState` / `useReducer` | 组件内部状态；复杂状态迁移用 reducer |
| 上下文 | `useContext` | 跨层读取，不替代状态管理 |
| 引用 | `useRef` / `useImperativeHandle` | 可变盒子 / 向父级暴露命令式方法 |
| 副作用 | `useEffect` / `useLayoutEffect` / `useInsertionEffect` | 同步外部系统 / 布局前 / CSS-in-JS 库专用 |
| 事件 | `useEffectEvent` | 在 Effect 里读最新值，但不重跑 Effect |
| 性能 | `useMemo` / `useCallback` / `useTransition` / `useDeferredValue` | 稳定引用 / 标记非紧急更新 / 延迟派生 |
| 标识与外部 | `useId` / `useSyncExternalStore` / `useDebugValue` | 可访问 ID / 订阅外部 store / DevTools 标签 |
| 表单与异步 | `useActionState` / `useOptimistic` / `useFormStatus` | React 19 的 Actions |
| 复用 | 自定义 Hook | 共享逻辑，不共享 state |

三条规则先记住：

1. **Hook 只能在组件或自定义 Hook 的顶层调用**，不能进 `if`、循环、普通函数；调用顺序必须稳定。
2. **自定义 Hook 必须以 `use` 开头**，内部可以调用其他 Hook；每次调用都有独立的 state。
3. **Effect 用来同步外部系统**，不是「组件更新后随便做点什么」；能算的派生值不要放进 Effect。

## 2. 规则：为什么不能条件调用

React 不通过变量名识别 Hook，而是依赖**每次渲染的调用顺序**。同一个组件里：

```tsx
const [a, setA] = useState(0);   // Hook 1
const [b, setB] = useState(0);   // Hook 2
```

React 内部按顺序保存这两个 state。如果某次渲染少调了一个：

```tsx
if (flag) {
  const [a, setA] = useState(0); // 顺序错位
}
const [b, setB] = useState(0);
```

下一次渲染 React 会把 `b` 当成第一个 Hook 的值，状态全乱。所以：

- 不在条件、循环、嵌套函数里调用 Hook；
- 自定义 Hook 以 `use` 开头，让 lint 能识别；
- 用 `eslint-plugin-react-hooks` 的 `rules-of-hooks` 和 `exhaustive-deps`；
- `use` 是例外：它不是 Hook，可以在条件/循环里调用（读取 Promise/Context），不要和 Hook 规则混在一起。

## 3. 状态：useState 与 useReducer

### 3.1 useState

```tsx
const [count, setCount] = useState(0);
```

- 参数是初始值；传函数则惰性初始化：`useState(() => buildInitial())` 只在首次渲染执行。
- 新值依赖旧值用函数式更新：`setCount(c => c + 1)`。
- 对象/数组更新要复制，不能原地改（第 2 篇实测过）。

### 3.2 useReducer

当状态有多个字段、更新逻辑复杂、或者下一个状态依赖多个值时：

```tsx
type State = { count: number; step: number };
type Action =
  | { type: 'inc' }
  | { type: 'dec' }
  | { type: 'step'; payload: number };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'inc':
      return { ...state, count: state.count + state.step };
    case 'dec':
      return { ...state, count: state.count - state.step };
    case 'step':
      return { ...state, step: action.payload };
    default:
      return state;
  }
}

const [state, dispatch] = useReducer(reducer, { count: 0, step: 1 });
```

选择标准：

| 场景 | useState | useReducer |
| --- | --- | --- |
| 单个独立值 | ✅ | 过度设计 |
| 多个字段一起变 | 多个 set 容易不同步 | ✅ 一个 action 一次迁移 |
| 更新规则多 | 回调里逻辑膨胀 | ✅ reducer 是纯函数，好测试 |
| 需要撤销/重放 | 难 | ✅ action 序列天然可记录 |

`dispatch` 本身稳定，可以放心传给子组件，不需要 `useCallback` 包。

## 4. useEffect：同步外部系统，不是生命周期

`useEffect` 的定位是「让组件和外部系统保持同步」：订阅、定时器、网络、DOM 操作。它不负责：

- 由 props/state 算出来的值（渲染时算）；
- 用户点击后的副作用（在事件处理函数里做）；
- 同步两个 state（用事件/派生代替）。

### 4.1 挂载、更新、清理

```tsx
useEffect(() => {
  const connection = createConnection(roomId);
  connection.connect();

  return () => {
    connection.disconnect();
  };
}, [roomId]);
```

- 依赖变化或组件卸载时，先执行上一次的 cleanup，再执行新的 effect。
- cleanup 必须能处理「还没建立好就卸载」的情况，且可重复执行。
- 开发环境 StrictMode 会故意 mount → unmount → mount，验证 cleanup；不要用 ref 标志绕过它。

实测挂载/卸载顺序：

```text
mount: child1:mount -> child2:mount -> parent:mount
unmount: parent:cleanup -> child1:cleanup -> child2:cleanup
```

**挂载时子 effect 先于父 effect，卸载时父 cleanup 先于子 cleanup。** 这是本机 React 19 的实测顺序，不要把业务逻辑依赖在这个顺序上；需要顺序就显式用状态/回调协调。

### 4.2 依赖数组：对象和函数是引用比较

```tsx
const options = { page: 1 };       // 每次渲染都是新对象
useEffect(() => {
  fetchList(options);
}, [options]);                     // 每次渲染都重新执行
```

实测：

```text
内联对象 options 的 effect 次数: 3
useMemo 稳定 options 的 effect 次数: 1
```

第一次挂载 + 两次点击：内联对象让 effect 跑了 3 次；`useMemo(() => ({ page: 1 }), [])` 稳定引用后只跑 1 次。

规则：

- 依赖数组写 effect 里读取的所有响应式值（props、state、context、组件内函数）。
- 原始值是值比较；对象/数组/函数是引用比较。
- 不要为了「只跑一次」而漏依赖；漏依赖会读到旧值（下一节）。
- 需要稳定对象/函数时用 `useMemo`/`useCallback`，或者把依赖拆成原始值。

### 4.3 闭包：effect 捕获的是那次渲染的值

```tsx
const [count, setCount] = useState(0);

useEffect(() => {
  const id = setInterval(() => {
    // 这个 count 永远是 effect 创建时那次渲染的 0
    setCount(count + 1);
  }, 1000);
  return () => clearInterval(id);
}, []);
```

实测用两个等价的 tick 函数连调两次：

```text
staleTick × 2 -> 1
再 functionalTick × 2 -> 3
```

- `staleTick` 捕获 `count = 0`，两次都设置成 1；
- `functionalTick` 用 `setCount(c => c + 1)`，两次累加到 3（先 1 再 2）。

修复优先级：

1. **函数式更新**：`setCount(c => c + 1)`。
2. **把值放进依赖**：`[count]`，但会重建定时器/订阅，按场景选。
3. **`useEffectEvent`**：Effect 里需要读最新值、但不希望 Effect 因它重跑时用（下一节）。
4. **`useRef` 保存最新值**：老写法，能用但不如 `useEffectEvent` 语义清楚。

### 4.4 异步请求与竞态

```tsx
useEffect(() => {
  const controller = new AbortController();

  fetch(`/api/users/${userId}`, { signal: controller.signal })
    .then(res => res.json())
    .then(data => setUser(data))
    .catch(error => {
      if (error.name !== 'AbortError') {
        setError(error);
      }
    });

  return () => controller.abort();
}, [userId]);
```

- `userId` 快速变化时，旧请求被 abort，不会用旧响应覆盖新状态。
- 没有 AbortController 时，用 `let ignore = false` + cleanup 置 true，也是常见写法。
- 不要在 effect 回调上直接写 `async`；要写就定义内部 async 函数再调用。
- loading/error 状态要一起设计，别只处理成功分支。

### 4.5 常见 effect 坑

- **effect 里 setState 且依赖不稳定**：无限循环；先检查依赖身份。
- **用 effect 同步派生值**：`fullName` 应该渲染时算，不是 `useEffect(() => setFullName(...))`。
- **漏 cleanup**：定时器、订阅、事件监听、AbortController 都要清。
- **依赖里放整个对象**：每次渲染都变；拆成字段或用 memo。
- **禁用 exhaustive-deps 注释**：通常是在掩盖闭包问题。

## 5. useLayoutEffect 与 useInsertionEffect

### 5.1 useLayoutEffect

`useLayoutEffect` 在 DOM 更新后、浏览器绘制前同步执行，适合读取布局、测量尺寸、滚动位置，避免闪烁：

```tsx
useLayoutEffect(() => {
  const height = ref.current.getBoundingClientRect().height;
  setHeight(height);
}, []);
```

实测执行顺序：

```text
执行顺序: useLayoutEffect -> useEffect
```

- 默认用 `useEffect`；只有「测量后立即改 DOM，避免闪一下」才用 layout effect。
- SSR 环境没有 DOM，`useLayoutEffect` 会警告；服务端渲染时用 `useEffect` 或 `useIsomorphicLayoutEffect` 兼容。

### 5.2 useInsertionEffect

`useInsertionEffect` 在 layout effect 之前运行，专供 CSS-in-JS 库插入 `<style>`；应用代码基本不用。知道它存在即可，别拿它做业务逻辑。

## 6. useContext：跨层读取，不替代状态

```tsx
const ThemeContext = createContext<'light' | 'dark'>('light');

function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const value = useMemo(() => ({ theme, setTheme }), [theme]);

  return (
    <ThemeContext.Provider value={value}>
      <Toolbar />
    </ThemeContext.Provider>
  );
}

function Toolbar() {
  const { theme } = useContext(ThemeContext);
  return <button className={theme}>theme</button>;
}
```

- Context 解决 props drilling，不解决高频状态管理；高频更新会让消费者重渲染。
- **Provider 的 value 身份很重要**：内联 `value={{ theme }}` 每次父渲染都是新对象，所有消费者都会重渲染。
- 实测：内联 value 时消费者渲染 2 次；`useMemo` 稳定 value + `React.memo` 消费者后 1 次（无关 state 更新不触发）。
- 拆分 Context：主题、用户、权限分开，避免一个变化带动全部消费者。
- Context 变化会绕过 `React.memo`；这是预期行为，不是 bug。
- 默认值只在没有 Provider 时使用；不要用默认值掩盖「忘了包 Provider」。

## 7. useRef：可变盒子，不触发渲染

```tsx
const inputRef = useRef<HTMLInputElement>(null);

useEffect(() => {
  inputRef.current?.focus();
}, []);
```

`useRef` 返回一个 `{ current }` 对象，整个组件生命周期内稳定。改 `current` 不会触发渲染。

实测：

```text
ref 改两次后: renders=1, 显示值=0, ref.current=2
再改一次 state: renders=2, 显示值=2
```

- 两次 `ref.current++` 后组件没有重渲染，页面上的值仍是 0；再改一次 state 才渲染，并把 `ref.current` 的 2 显示出来。
- 不要用 ref 存「渲染需要显示的值」；显示值用 state。
- 不要在渲染过程中读写 ref（初始化除外）；需要「最新值」时在 effect/事件里更新。
- 常见用途：DOM 引用、定时器 id、上一次的值、命令式 API。

### 7.1 useImperativeHandle

父级需要调用子组件方法时，不要暴露整个 DOM，显式暴露最小 API：

```tsx
function FancyInput({ ref }: { ref: React.Ref<{ focus(): void }> }) {
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
  }), []);

  return <input ref={inputRef} />;
}
```

React 19 里函数组件可以直接接收 `ref` prop；`forwardRef` 仍然可用，但不再是所有场景的必需品。

## 8. useMemo 与 useCallback

```tsx
const visible = useMemo(
  () => items.filter(item => item.name.includes(query)),
  [items, query],
);

const onSelect = useCallback(
  (id: string) => setSelected(id),
  [],
);
```

- `useMemo` 缓存计算结果；`useCallback` 缓存函数引用（等价于 `useMemo(() => fn, deps)`）。
- 它们优化的是**引用身份**和**昂贵计算**，不是「让代码更快」的默认开关。
- 传给 `React.memo` 子组件的对象/函数、effect 依赖、Context value 是典型场景。
- 依赖必须完整；缓存的函数仍然会捕获依赖里的值。
- React 可能丢弃缓存（语义上不是保证），不要用它们实现正确性。
- React Compiler 会自动做一部分 memo；手写之前先测量。

## 9. useTransition 与 useDeferredValue

这两个 Hook 用来把「不紧急的更新」延后，保持输入/点击响应。

```tsx
const [isPending, startTransition] = useTransition();

function onChange(next: string) {
  setInput(next);                 // 紧急：输入框立即更新
  startTransition(() => {
    setQuery(next);               // 非紧急：列表筛选可以稍后
  });
}
```

```tsx
const deferredQuery = useDeferredValue(query);
const list = useMemo(
  () => filterHugeList(deferredQuery),
  [deferredQuery],
);
```

- `useTransition` 标记「这次 setState 可以被打断」，`isPending` 表示还有非紧急更新。
- `useDeferredValue` 延迟一个值，让昂贵的派生先等一等。
- 它们不是 debounce：不会减少请求次数，也不取消网络；请求取消仍然用 AbortController。
- 只有在渲染真的卡顿时才有收益；先测量。

## 10. useId、useSyncExternalStore、useDebugValue

### 10.1 useId

```tsx
function Field() {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>Name</label>
      <input id={id} />
    </>
  );
}
```

实测两个实例：

```text
两个 id: _r_0_ / _r_1_
唯一: true, 重渲染后稳定: true
```

- 用于 `htmlFor`/`id`、ARIA 关联；SSR 和客户端一致。
- 格式是实现细节，不要依赖 `_r_0_` 这种字符串。
- 不要用 `useId` 当列表 key；key 应该来自数据。

### 10.2 useSyncExternalStore

订阅 React 之外的数据源（浏览器 API、外部 store）：

```tsx
function subscribe(callback: () => void) {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

export function useOnline() {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}
```

第三个参数是服务端快照，SSR 必需。比起在 effect 里手动 `addEventListener` + setState，它能避免撕裂和订阅时序问题。

### 10.3 useDebugValue

只在 React DevTools 里显示自定义 Hook 的标签：

```tsx
export function useOnline() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  useDebugValue(online ? 'online' : 'offline');
  return online;
}
```

生产环境没有额外开销；不要用它做业务逻辑。

## 11. useEffectEvent 与 React 19 的新 Hook

### 11.1 useEffectEvent

React 19.2 引入的 `useEffectEvent` 解决「Effect 里要读最新值，但不想因为值变化重跑 Effect」：

```tsx
const onConnected = useEffectEvent(() => {
  showToast(`connected to ${roomId}`, theme);
});

useEffect(() => {
  const connection = createConnection(serverUrl, roomId);
  connection.on('connected', onConnected);
  connection.connect();
  return () => connection.disconnect();
}, [roomId]); // theme 不放进依赖
```

规则：

- 只能在组件/自定义 Hook 顶层调用；
- 只能在 Effect（或另一个 Effect Event）里调用；
- 不要传给子组件，不要放进依赖数组；
- 它永远读最新提交的 props/state，但身份每次渲染都变；
- 不要拿它当「不写依赖」的借口，只用于真正的事件逻辑。

### 11.2 `use`

`use` 读 Promise 或 Context：

```tsx
const theme = use(ThemeContext);
const data = use(dataPromise);
```

它**不是 Hook**，可以在条件和循环里调用；读取 Promise 时组件会挂起，需要 Suspense 边界。

### 11.3 Actions：useActionState / useFormStatus / useOptimistic

```tsx
const [state, formAction, isPending] = useActionState(
  async (previous, formData) => {
    return await save(formData);
  },
  initialState,
);

return (
  <form action={formAction}>
    <input name="title" />
    <button disabled={isPending}>save</button>
  </form>
);
```

- `useActionState`：表单 action 的状态、pending、错误。
- `useFormStatus`（从 `react-dom` 导入）：在表单子组件里读父表单的 pending 状态。
- `useOptimistic`：先显示乐观结果，失败再回滚。

## 12. 自定义 Hook：共享逻辑，不共享 state

自定义 Hook 就是一个以 `use` 开头、内部调用其他 Hook 的函数：

```tsx
function useToggle(initial = false) {
  const [on, setOn] = useState(initial);
  const toggle = useCallback(() => setOn(v => !v), []);
  return [on, toggle] as const;
}

function Panel() {
  const [open, toggle] = useToggle(false);
  return <button onClick={toggle}>{open ? 'close' : 'open'}</button>;
}
```

关键点：

- **每次调用都是独立的 state**；两个组件用同一个 `useToggle` 互不影响。
- 共享的是逻辑，不是数据；要共享数据用 Context/store/提升 state。
- 命名以 `use` 开头，lint 才会检查 Hook 规则。
- 返回值用 tuple（像 `useState`）还是对象（多个值）看调用体验；tuple 可以重命名，对象更易扩展。
- 自定义 Hook 可以调用其他自定义 Hook，形成组合。
- 纯计算函数不需要 Hook；只有用到 state/effect/ref/context 等才需要。

### 12.1 useDebounce

```tsx
export function useDebounce<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);

  return debounced;
}
```

- 输入快速变化时，只有最后一次停下 `delay` 毫秒后才更新 `debounced`。
- cleanup 清掉上一个 timer，避免旧值后到。
- 实测：输入 `B` 后立即读仍是 `A`，70ms 后变 `B`（delay=40ms）。

### 12.2 useLocalStorage

```tsx
export function useLocalStorage<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    if (typeof window === 'undefined') {
      return initial;
    }
    const raw = window.localStorage.getItem(key);
    if (raw === null) {
      return initial;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return initial;
    }
  });

  useEffect(() => {
    window.localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue] as const;
}
```

- 惰性初始化只读一次 localStorage；不要在渲染里反复 JSON.parse。
- SSR 没有 `window`，要返回 initial。
- 跨标签页同步需要额外监听 `storage` 事件；这个版本只保证当前页。
- 实测：初始 `A`，点按钮设为 `B` 后 state 和 localStorage 都是 `B`。

### 12.3 useFetch

```tsx
type FetchState<T> = {
  data?: T;
  loading: boolean;
  error?: Error;
};

export function useFetch<T>(url: string): FetchState<T> {
  const [state, setState] = useState<FetchState<T>>({ loading: true });

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });

    fetch(url, { signal: controller.signal })
      .then(res => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json() as Promise<T>;
      })
      .then(data => setState({ data, loading: false }))
      .catch(error => {
        if (error instanceof Error && error.name === 'AbortError') {
          return;
        }
        setState({
          error: error instanceof Error ? error : new Error(String(error)),
          loading: false,
        });
      });

    return () => controller.abort();
  }, [url]);

  return state;
}
```

- 请求随 `url` 变化重跑；cleanup abort 旧请求，避免竞态。
- loading/error/data 是一个整体，不要用三个独立 state 造成非法组合。
- 生产项目更常用 TanStack Query/SWR；这个 Hook 适合理解原理或小项目。

### 12.4 useInterval（配合 useEffectEvent）

```tsx
export function useInterval(callback: () => void, delay: number | null) {
  const onTick = useEffectEvent(callback);

  useEffect(() => {
    if (delay === null) {
      return;
    }
    const id = setInterval(onTick, delay);
    return () => clearInterval(id);
  }, [delay]);
}
```

- `useEffectEvent` 永远读最新的 `callback`，所以 `delay` 不变时不需要重建定时器。
- 传统写法用 `useRef` 保存最新 callback；`useEffectEvent` 语义更明确。
- 传 `null` 暂停，是常见的「可暂停定时器」接口。

### 12.5 useOnline / useMediaQuery

```tsx
export function useMediaQuery(query: string) {
  const subscribe = useCallback((callback: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', callback);
    return () => media.removeEventListener('change', callback);
  }, [query]);

  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
```

- 订阅函数用 `useCallback` 稳定；`query` 变化时重新订阅。
- `getSnapshot` 必须返回稳定值（boolean/string），不要每次返回新对象，否则会无限重渲染。
- `useOnline` 同理，用 `navigator.onLine`。

### 12.6 组合与测试

```tsx
export function useDebouncedSearch(query: string) {
  const debounced = useDebounce(query, 300);
  const result = useFetch(`/api/search?q=${encodeURIComponent(debounced)}`);
  return { debounced, ...result };
}
```

- 自定义 Hook 可以组合；每个 Hook 只负责一件事。
- 测试用 `@testing-library/react` 的 `renderHook`，或者用一个测试组件把返回值渲染出来；测行为，不测内部 state 名。
- 测试 cleanup：卸载后定时器/订阅/请求是否停止。

## 13. 实测：Hook 行为摘要

环境：Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。完整脚本在 `labs/react-hooks`（`hooks-lab.ts`）。

```text
== effect 顺序与清理 ==
mount: child1:mount -> child2:mount -> parent:mount
unmount: parent:cleanup -> child1:cleanup -> child2:cleanup

== 依赖数组 ==
内联对象 options 的 effect 次数: 3
useMemo 稳定 options 的 effect 次数: 1

== 闭包 ==
staleTick × 2 -> 1
再 functionalTick × 2 -> 3

== useRef ==
ref 改两次后: renders=1, 显示值=0, ref.current=2
再改一次 state: renders=2, 显示值=2

== useContext ==
内联 value: consumer 渲染 2 次
useMemo value: consumer 渲染 1 次

== layout vs passive ==
执行顺序: useLayoutEffect -> useEffect

== useId ==
两个 id: _r_0_ / _r_1_
唯一: true, 重渲染后稳定: true

== 自定义 Hook ==
useToggle: true
useDebounce: 输入 B 后立即=A, 70ms 后=B
useLocalStorage: state=B, localStorage="B"
```

对应的结论：

- Effect 挂载子→父、清理父→子（本机行为，不要依赖顺序写业务）。
- 对象依赖是引用比较；稳定引用后 effect 只跑一次。
- 闭包读到旧值；函数式更新才累加。
- ref 改值不渲染；state 才触发渲染。
- Context value 身份不对会让消费者白渲染；`useMemo` + memo 消费者可避免无关更新。
- layout effect 在 passive effect 之前。
- useId 唯一、跨渲染稳定。
- 自定义 Hook 的行为与组件内直接写 Hook 一致。

## 14. 常见坑与 checklist

1. Hook 放进 `if`/循环/普通函数 → 调用顺序错乱；只在顶层。
2. 自定义 Hook 不以 `use` 开头 → lint 不检查，容易漏规则。
3. `useEffect` 漏依赖 → stale closure；不要用注释关闭 exhaustive-deps。
4. 依赖里放内联对象/函数 → 每次渲染都变；拆原始值或 memo。
5. effect 里 setState 且依赖不稳定 → 无限循环。
6. 定时器/订阅/请求不 cleanup → 内存泄漏、竞态、卸载后 setState。
7. 用 effect 同步派生值 → 多余渲染和中间不一致；渲染时算。
8. Context value 内联 → 所有消费者重渲染；`useMemo` value + 拆 Context。
9. 用 ref 存需要显示的值 → 不渲染；显示值用 state。
10. `useMemo`/`useCallback` 到处包 → 增加复杂度，收益没测量；先 profile。
11. `useLayoutEffect` 在 SSR 用 → 警告；默认 `useEffect`。
12. `useId` 当列表 key → 身份不对；key 用数据 id。
13. `useTransition` 当 debounce → 不取消请求；请求用 AbortController。
14. 自定义 Hook 里复制一份 props/state → 不同步；直接读，或用事件/组合。

## 15. 参考

- react.dev：[Hooks Reference](https://react.dev/reference/react/hooks)
- react.dev：[Synchronizing with Effects](https://react.dev/learn/synchronizing-with-effects)
- react.dev：[You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect)
- react.dev：[Reusing Logic with Custom Hooks](https://react.dev/learn/reusing-logic-with-custom-hooks)
- react.dev：[useEffectEvent](https://react.dev/reference/react/useEffectEvent)
- react.dev：[React 19 Actions](https://react.dev/reference/react/useActionState)
- [eslint-plugin-react-hooks](https://www.npmjs.com/package/eslint-plugin-react-hooks)
- 实验代码与原始输出：[labs/react-hooks](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-hooks)
- 本站：[React 入门 04：组件封装与 props](/2026/12/react-basics-04/)
