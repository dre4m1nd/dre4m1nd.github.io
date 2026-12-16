---
title: React 入门 02：className、内联样式与 useState，先分清哪些值不该放进 state
date: 2026-12-11 19:45:13
description: 用 React 19 + jsdom 把初学最容易被绊住的几个行为跑出来：同一次点击里 setCount(count+1) 调 3 次只 +1，函数式更新才 +3；对象 state 原地改再 set 同一引用，渲染次数停在 1、DOM 停在旧值；派生的 fullName 会跟着变，冗余 state 不会。另附 className、内联样式最终渲染成的 DOM 属性，以及 state 该拆分、提升、派生的判断标准。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - useState
cover: /img/2026/12/react-basics-02.jpg
---

> 这是「React 入门」专栏的第 2 篇，上一篇是 [React 生态全景](/2026/12/react-basics-01/)。学 React 的前几个小时，最容易卡在三个「看起来只是写法」的地方：`class` 要写成 `className`、样式要写双大括号、`useState` 设了值页面却没变。
>
> 这篇不堆概念，先用 React 19 + jsdom 把行为跑出来：同一次点击里连调 3 次 `setCount(count + 1)`，计数只走到 **1**；换成函数式更新才走到 **3**。对象 state 原地改字段再 set 同一引用，渲染次数停在 **1**、DOM 停在旧值；换一个新对象才更新到 **2** 次。派生的 `fullName` 会跟着 `firstName` 变，冗余存一份的 `fullName` 不会。所有输出都在 `labs/react-basics`，可以照着复现。下一篇是 [列表 key 与条件渲染](/2026/12/react-basics-03/)。

## 1. 结论先行

| 你看到的现象 | 写法 | 实测结果 |
| --- | --- | --- |
| `class` 不生效 | JSX 用 `className` | 最终 DOM 是 `class="card active"` |
| 样式写了没反应 | `style={{ backgroundColor: 'rgb(97, 218, 251)', fontSize: 20 }}` | 最终 DOM 是 `style="background-color: rgb(97, 218, 251); font-size: 20px;"` |
| 连点三次只加一 | `setCount(count + 1)` × 3 | **1** |
| 函数式更新才对 | `setCount(c => c + 1)` × 3 | **3** |
| 改了对象页面不动 | 原地改字段，再 set 同一引用 | 渲染次数 **1**，DOM 仍是旧值 |
| 派生值不同步 | 冗余存一份 `fullName` | 源 state 变了，冗余值仍是旧值 |

三句话：

1. **`className` 和 `style` 是 JSX 的属性写法问题**：前者是字符串，后者是对象；样式对象的键用 camelCase，数字多数会自动补 `px`。
2. **`useState` 拿到的是本次渲染的快照**：事件处理函数里的 `count` 不会因为 `setCount` 立刻改变；依赖上一次值时用函数式更新。
3. **能从 state 算出来的值，不要再存一份 state**；独立变化的值拆开存，需要共享的值提到共同父组件。

## 2. 先跑一个最小例子

用 Vite 起一个 React 项目：

```bash
npm create vite@latest react-basics -- --template react-ts
cd react-basics
npm install
npm run dev
```

把 `src/App.tsx` 换成：

```tsx
import { useState } from 'react';
import './App.css';

export default function App() {
  const [count, setCount] = useState(0);
  const [firstName, setFirstName] = useState('Ada');
  const [lastName, setLastName] = useState('Lovelace');

  // 派生值：每次渲染重新算，不占 state
  const fullName = `${firstName} ${lastName}`;

  return (
    <div className="card">
      <h1 style={{ fontSize: 24, color: '#1f2d3d' }}>{fullName}</h1>
      <p>count: {count}</p>
      <button
        className="btn primary"
        onClick={() => setCount(c => c + 1)}
      >
        +1
      </button>
      <input
        value={firstName}
        onChange={e => setFirstName(e.target.value)}
      />
      <input
        value={lastName}
        onChange={e => setLastName(e.target.value)}
      />
    </div>
  );
}
```

`src/App.css`：

```css
.card {
  padding: 24px;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}

.btn {
  padding: 8px 14px;
  border: 0;
  border-radius: 8px;
}

.btn.primary {
  background: #425aef;
  color: #fff;
}
```

这个例子里同时出现了 `className`、内联 `style`、三个 `useState` 和一个派生值。下面逐个拆。

## 3. className 与内联样式

### 3.1 `className` 不是 `class`

JSX 最终会变成 DOM 属性，但 React 用的是 DOM 的属性名：

| HTML | JSX |
| --- | --- |
| `class="card"` | `className="card"` |
| `for="name"` | `htmlFor="name"` |
| `onclick="..."` | `onClick={...}` |
| `tabindex="0"` | `tabIndex={0}` |
| `style="color: red"` | `style={{ color: 'red' }}` |

写 `class` 会触发 React 的警告，别依赖它生效。动态类名就是普通字符串拼接：

```tsx
<button className={`btn ${active ? 'active' : ''}`}>
  切换
</button>
```

类名适合：静态样式、主题、`:hover`、媒体查询、复用设计系统。它最终落在 DOM 的 `class` 属性上：

```html
<div id="styled" class="card active" style="background-color: rgb(97, 218, 251); font-size: 20px; padding: 8px 12px;">hi</div>
```

这是实验里 `className="card active"` + 内联样式渲染出来的真实结果。

### 3.2 内联样式是对象，不是字符串

双大括号不是特殊语法：外层 `{}` 表示「这里开始一个 JS 表达式」，内层 `{}` 是对象字面量。

```tsx
<div
  style={{
    backgroundColor: '#fff',
    fontSize: 16,
    marginTop: 8,
    lineHeight: 1.5,
  }}
/>
```

规则：

- 键用 **camelCase**：`background-color` → `backgroundColor`，`font-size` → `fontSize`。
- 数字默认补 `px`（`fontSize: 16` → `16px`）；`lineHeight`、`opacity`、`zIndex` 这类无单位属性保持数字。
- 值可以是字符串（`'1.5rem'`、`'50%'`）或数字。
- 不能写 `style="color: red"`；JSX 里那是字符串，不是样式对象。

内联样式适合：由数据算出来的值（进度条宽度、根据状态变的颜色）、一次性覆盖。**不适合**把整页样式都塞进去：它没有 `:hover`、媒体查询，复用差，而且每次渲染都会创建新对象。常规做法是 `className` 管静态样式，`style` 只管动态的那一两个值。

## 4. useState：快照、批处理与不可变更新

### 4.1 声明与渲染

```tsx
const [count, setCount] = useState(0);
```

数组解构：第一个是本次渲染的值，第二个是更新函数。调用 `setCount` 不会改变当前 `count` 变量，而是**请求 React 用新值重新渲染组件**。重新渲染时，`useState` 返回新值，函数体再跑一遍。

### 4.2 连调三次为什么只加一

```tsx
function BadCounter() {
  const [count, setCount] = useState(0);

  return (
    <button
      onClick={() => {
        setCount(count + 1);
        setCount(count + 1);
        setCount(count + 1);
      }}
    >
      {count}
    </button>
  );
}
```

实测点击一次，按钮显示 **1**，不是 3。因为这次渲染里 `count` 一直是 0，三次调用都在说「把 state 设为 1」；React 批处理这些更新，最后只渲染一次。

依赖上一次值时，用函数式更新：

```tsx
function GoodCounter() {
  const [count, setCount] = useState(0);

  return (
    <button
      onClick={() => {
        setCount(c => c + 1);
        setCount(c => c + 1);
        setCount(c => c + 1);
      }}
    >
      {count}
    </button>
  );
}
```

实测显示 **3**。`c => c + 1` 拿到的是队列里上一次更新后的值，所以三次能累加。

判断标准很简单：**新值要不要用到旧值？要，就用函数式更新。** 定时器、异步回调、连续点击都容易踩这个坑。

### 4.3 对象和数组：不要原地改

```tsx
function Form() {
  const [form, setForm] = useState({ name: 'A' });

  return (
    <>
      <p>{form.name}</p>

      <button
        onClick={() => {
          form.name = 'B';
          setForm(form);
        }}
      >
        mutate
      </button>

      <button onClick={() => setForm({ ...form, name: 'C' })}>
        replace
      </button>
    </>
  );
}
```

实测：

- 点 `mutate`：渲染次数停在 **1**，DOM 仍然是 `A`。React 用 `Object.is` 比较新旧 state，同一个引用直接跳过渲染；就算渲染了，原地修改也会让「上一次渲染用了什么值」变得不可追踪。
- 点 `replace`：渲染次数变成 **2**，DOM 更新为 `C`。

规则：**state 里的对象和数组当只读**。更新时复制出新对象/新数组：

```tsx
interface Item {
  id: string;
  done: boolean;
}
interface User {
  name: string;
  address: { city: string };
}

// 数组追加
setItems([...items, newItem]);

// 数组删除
setItems(items.filter(item => item.id !== id));

// 数组里改一项
setItems(items.map(item =>
  item.id === id ? { ...item, done: true } : item
));

// 嵌套对象：每一层都要复制
setUser({
  ...user,
  address: { ...user.address, city: 'Shanghai' },
});
```

### 4.4 几个容易忽略的点

- `setCount(0)` 时如果 `count` 已经是 0，React 通常会跳过本次渲染（也可能先渲染一次再 bail out）；不要靠「set 了就一定渲染」做副作用。
- 一次事件里的多个 `setState` 会被批处理，通常只渲染一次；渲染次数不是 set 的次数。
- 初始化开销大时用惰性初始化：`useState(() => buildInitialState())`，函数只在首次渲染执行。
- Hook 只能在组件/自定义 Hook 的顶层调用，不能放进 `if`、循环或普通函数里。

## 5. 派生状态：能算出来的，不要再存

```tsx
const [firstName, setFirstName] = useState('Ada');
const [lastName] = useState('Lovelace');

// 派生：每次渲染重新算
const fullName = `${firstName} ${lastName}`;
```

如果再多存一份：

```tsx
// 冗余 state：需要自己手动同步，总有漏掉的分支
const [fullName, setFullName] = useState('Ada Lovelace');
```

实测把 `firstName` 改成 `Grace` 后：

- 派生的 `fullName` 变成 `"Grace Lovelace"`；
- 冗余的 `fullName` 仍是 `"Ada Lovelace"`，除非你手动同步——而手动同步总有漏掉的分支。

判断标准：

| 值 | 怎么处理 |
| --- | --- |
| 能从 props/state 算出来（全名、总价、过滤后的列表、是否有效） | **渲染时算**，不存 state |
| 计算很贵（大数组排序/复杂聚合） | 先用 `useMemo` 包起来，仍然不存 state |
| 用户输入、开关、选中项 | 存 state |
| 只用于重置组件的标识 | 用 `key`，不要塞进 state |

**不要把 props 复制进 state 当初始值**：

```tsx
interface ProfileProps {
  userId: string;
  name: string;
}

function Profile(props: ProfileProps) {
  // 只在首次渲染取 props.name；之后 props 变了，state 不会跟着变
  const [name, setName] = useState(props.name);
  // ...
}
```

要么直接用 `props.name`，要么用 `key` 让组件在身份变化时重置：

```tsx
<Profile key={userId} userId={userId} />
```

## 6. state 该拆还是该合

这部分就是常说的「拆分 state」和「提升 state」。

### 6.1 按「是否一起变」拆

| 场景 | 建议 |
| --- | --- |
| `firstName`、`lastName` 各自输入 | 分开两个 `useState`，更新互不影响 |
| 地址的 `street`、`city`、`zip` 总是一起提交 | 合成一个对象，减少 set 次数 |
| 列表和「选中项」 | 分开：列表变不代表选中项变 |

没有绝对标准，判断依据是**更新是否总是一起发生**。一起变就合并，独立变就拆开。

### 6.2 别用多个布尔表达一个状态

```tsx
// 可能出现 isLoading=true 且 isError=true 的矛盾组合
const [isLoading, setIsLoading] = useState(false);
const [isError, setIsError] = useState(false);
const [isSuccess, setIsSuccess] = useState(false);
```

换成一个枚举：

```tsx
type Status = 'idle' | 'loading' | 'error' | 'success';
const [status, setStatus] = useState<Status>('idle');
```

不可能的状态从一开始就表达不出来，渲染分支也更好写。

### 6.3 提升到共同父组件

两个兄弟组件需要同一份数据时，把 state 放到最近的共同父组件，通过 props 往下传：

```tsx
function Parent() {
  const [text, setText] = useState('');

  return (
    <>
      <Input value={text} onChange={setText} />
      <Preview text={text} />
    </>
  );
}

function Input({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <input
      value={value}
      onChange={e => onChange(e.target.value)}
    />
  );
}

function Preview({ text }: { text: string }) {
  return <p>{text || '还没有输入'}</p>;
}
```

`Input` 不再自己存一份，值由父组件统一持有——这就是受控组件。父组件的 state 一变，两个子组件拿到同一份新值，不会出现「输入框和预览不同步」。

## 7. 实验：这些结论是怎么跑出来的

- 环境：Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。
- 脚本 `react-basics.ts` 用 TypeScript strict + `React.createElement` 写组件，避免在 Node 里引入 JSX 编译链；文章里的 TSX 与它等价。
- 每次点击都用 `act()` 包住，读的是 React 刷新后的真实 DOM。

完整输出：

```text
== 直接值 vs 函数式更新（一次点击里连调三次）==
setCount(count + 1) × 3 -> 1
setCount(c => c + 1) × 3 -> 3

== 对象 state：原地修改 vs 新对象 ==
mutate 同一引用后: name=A, renders=1
replace 新对象后: name=C, renders=2

== 派生状态 vs 冗余 state ==
first 改成 Grace 后: derived="Grace Lovelace", redundant="Ada Lovelace"

== className 与内联样式 ==
<div id="styled" class="card active" style="background-color: rgb(97, 218, 251); font-size: 20px; padding: 8px 12px;">hi</div>
```

代码与日志：[labs/react-basics](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-basics)。

## 8. 初学者 checklist

1. JSX 写 `className`，不写 `class`；`for` 写 `htmlFor`。
2. 内联样式是对象：`style={{ fontSize: 16 }}`，键用 camelCase。
3. `useState` 的解构顺序是 `[值, 更新函数]`，不要直接改值。
4. 新值依赖旧值：`setCount(c => c + 1)`。
5. 对象/数组更新要复制，不 push、不 splice、不原地赋值。
6. 能算出来的值不要存 state；贵的计算用 `useMemo`，但仍不存。
7. 独立变化的值拆开存；总是一起变的值合并。
8. 用状态枚举代替多个互斥布尔。
9. 兄弟组件共享的值提升到共同父组件；用 `key` 重置组件身份。
10. Hook 只在顶层调用，不要放进条件或循环。

## 9. 参考

- react.dev：[Adding Interactivity](https://react.dev/learn/adding-interactivity)（state 快照、批处理、更新对象/数组）
- react.dev：[Managing State](https://react.dev/learn/managing-state)（状态结构、提升、保留与重置）
- react.dev：[Describing the UI](https://react.dev/learn/describing-the-ui)（JSX、className、样式）
- MDN：[CSSStyleDeclaration](https://developer.mozilla.org/en-US/docs/Web/API/CSSStyleDeclaration)
- 实验代码：[labs/react-basics](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-basics)
