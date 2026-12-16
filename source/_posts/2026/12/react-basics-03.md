---
title: React 入门 03：列表 key 与条件渲染——为什么 0 会显示在页面上
date: 2026-12-11 22:27:07
description: 列表渲染的 key 不是可选装饰：用 index 当 key，删掉第一项后第二项的组件 state 会跟着位置走（实测 B+2）；换成稳定 id 才变成 B+0。条件渲染里 count && <p> 在 count=0 时会把 0 渲染到页面上，必须写成 count > 0 &&；items.length 同理。附 react.dev 关键段落摘录与 React 19 + jsdom 原始输出。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - 列表渲染
cover: /img/2026/12/react-basics-03.jpg
---

> 这是「React 入门」专栏的第 3 篇（核心语法第 2 节），上一篇是 [useState 与样式](/2026/12/react-basics-02/)。列表和条件渲染是 React 里最像普通 JavaScript 的两块，也是「看起来对、跑起来错」最多的地方。
>
> 这篇把三个行为跑出来：`map` 不给 key 会警告；用 index 当 key，删掉第一项后第二行的组件 state 会继承第一行（实测 `B+2`），换成稳定 id 才是 `B+0`；`count && <p>` 在 `count=0` 时会把 **0** 渲染到页面上，必须写成 `count > 0 &&`。react.dev 的原文段落按主题摘录在文末，没有整篇搬运。下一篇是 [组件封装与 props](/2026/12/react-basics-04/)。

## 1. 结论先行

| 场景 | 写法 | 实测结果 |
| --- | --- | --- |
| 列表没 key | `items.map(item => <li>{item.name}</li>)` | React 警告缺少 key |
| 兄弟 key 重复 | 两个元素都写 `key={1}` | React 警告 same key |
| 用 index 当 key，删第一项 | `key={index}` | 第二行继承第一行 state：**B+2** |
| 用稳定 id 当 key，删第一项 | `key={item.id}` | state 跟着数据走：**B+0** |
| `count && <p>`，count=0 | 数字在 `&&` 左边 | 页面渲染出 **0** |
| `count > 0 && <p>` | 左边是布尔 | 什么都不渲染 |
| `items.length && <List/>`，空数组 | 数字在左边 | 页面渲染出 **0** |
| `items.length > 0 && <List/>` | 左边是布尔 | 什么都不渲染 |

两句话：

1. **key 是 React 判断「这一项还是不是上一次那一项」的身份标识**。它会决定组件 state、DOM 和输入框内容跟着谁走；index 只是位置，不是身份。
2. **`&&` 返回的是左操作数，不是布尔值**。左边是 `0` 时表达式结果就是 `0`，React 会老老实实把 `0` 渲染成文本；要写 `count > 0` 或 `items.length > 0`。

## 2. 列表渲染：`map` + key

```tsx
interface Todo {
  id: string;
  text: string;
}

function TodoList({ todos }: { todos: Todo[] }) {
  return (
    <ul>
      {todos.map(todo => (
        <li key={todo.id}>
          {todo.text}
        </li>
      ))}
    </ul>
  );
}
```

`map` 返回一个 React 元素数组，React 会把数组展开渲染。**key 要写在 `map` 返回的最外层元素上**：

```tsx
// 对：key 在 TodoItem 上
{todos.map(todo => (
  <TodoItem key={todo.id} todo={todo} />
))}

// 错：key 写在组件内部的 <li> 上，React 看不到
{todos.map(todo => (
  <TodoItem todo={todo} />
))}
```

key 的规则：

| 规则 | 说明 |
| --- | --- |
| 兄弟之间唯一 | 同一个数组里不能重复；不同数组之间可以重复 |
| 跨渲染稳定 | 同一项在两次渲染中 key 不变，React 才能复用它的 state/DOM |
| 不要用 `Math.random()` / `Date.now()` | 每次渲染 key 都变，所有项都会卸载重建，输入框会丢内容 |
| 不要默认用 index | 插入、删除、排序后位置会变；index 适合「列表永远不变」的纯展示场景 |
| key 不会作为 prop 传给组件 | 组件里拿不到 `props.key`；业务需要的 id 要另外传 |

如果数据没有稳定 id，可以在数据进入列表前生成一次并保存（例如后端返回的 UUID），不要在渲染时现生成。

## 3. 为什么需要 key：身份，而不是位置

React 渲染列表时，会把新旧的子元素按位置和 key 对比：

- **key 相同、元素类型相同** → 复用同一个组件实例和 DOM，保留 state、输入框内容、焦点。
- **key 不同或类型不同** → 卸载旧的，挂载新的。

不写 key 时，React 默认用 index 当 key。列表一旦插入、删除或重排，位置和数据的对应关系就变了，state 会跟着位置走。

实验里每一行有自己的计数器：

```tsx
function Row({ label }: { label: string }) {
  const [count, setCount] = useState(0);

  return (
    <li>
      {label}
      <button onClick={() => setCount(c => c + 1)}>+{count}</button>
    </li>
  );
}

interface Item {
  id: string;
  label: string;
}

function List({ items, idKey }: { items: Item[]; idKey: boolean }) {
  return (
    <ul>
      {items.map((item, index) => (
        <Row
          key={idKey ? item.id : index}
          label={item.label}
        />
      ))}
    </ul>
  );
}
```

步骤：渲染 A、B、C → 点 A 的按钮两次（A 的 state 变成 2）→ 删掉 A，只剩 B、C。实测：

| key 方案 | 删除 A 后 |
| --- | --- |
| `key={index}` | **B+2, C+0** |
| `key={item.id}` | **B+0, C+0** |

用 index 时，B 从 index 1 挪到 index 0，React 认为「index 0 还是同一个组件」，于是把 A 的 state（2）交给了 B；B 自己的 0 则跟着 index 1 给了 C。页面上看就是：**删了 A，B 的计数器凭空多了 2**。用 id 时，B 的 key 一直是 `b`，state 跟着 B 走，删除 A 不影响它。

这就是 key 的意义：**它不是给开发者看的，是给 React 做身份匹配的**。key 选错不会报错，只会出现「输入框内容串行」「弹窗状态跑到另一行」「动画重放」这类很难查的 bug。

## 4. 条件渲染：三种写法

### 4.1 提前 return

```tsx
function Greeting({ user }: { user: { name: string } | null }) {
  if (!user) {
    return <Login />;
  }

  return <h1>Hello, {user.name}</h1>;
}
```

适合「不满足条件就整个组件不渲染」的场景。返回 `null` 表示什么都不渲染。

### 4.2 三元表达式

```tsx
{isLoading ? <Spinner /> : <UserList users={users} />}
```

适合二选一。分支多了就拆成变量或子组件，别叠三层三元。

### 4.3 逻辑与 `&&`

```tsx
{count > 0 && <Badge count={count} />}
```

适合「条件成立才渲染，不成立什么都不加」。**左边一定要是布尔表达式**，下一节解释为什么。

## 5. 短路陷阱：0 会被渲染出来

JavaScript 的 `&&` 返回的是操作数，不是布尔值：

```ts
0 && 'x'        // 0
2 && 'x'        // 'x'
'' && 'x'       // ''
null && 'x'     // null
NaN && 'x'      // NaN
```

React 会忽略 `null`、`undefined`、`true`、`false`，但**数字和字符串会作为文本渲染**。所以：

```tsx
// count 为 0 时，页面显示一个 0
{count && <p>有 {count} 条新消息</p>}

// 正确：左边是布尔，false 被 React 忽略
{count > 0 && <p>有 {count} 条新消息</p>}
```

实测 `count = 0, items = []`：

```text
count && ...         -> text="0"
count > 0 && ...     -> text=""
items.length && ...  -> text="0"
items.length > 0 &&  -> text=""
```

空列表的常见写法也踩同一个坑：

```tsx
// 空数组时渲染 0，而且没有空状态提示
{items.length && <List items={items} />}

// 正确：显式布尔 + 空状态
{items.length > 0
  ? <List items={items} />
  : <EmptyState />}
```

几个把左边变成布尔的写法（按语义选）：

```tsx
{count > 0 && <Badge />}        // 正数
{count !== 0 && <Badge />}      // 非零，负数也算
{Boolean(count) && <Badge />}   // 真值判断
{!!count && <Badge />}          // 同上，简写
```

推荐前两种：意图最清楚。`count === 0 && <Empty/>` 也是合法的，因为比较结果是布尔。

字符串同理：`name && <p>{name}</p>` 在 `name === ''` 时不会显示内容（空字符串渲染为空），但类型仍然是字符串；用 `name.length > 0` 更明确。

## 6. 组合：列表 + 空状态 + loading

```tsx
interface User {
  id: string;
  name: string;
}

function UserList({ users, isLoading }: { users: User[]; isLoading: boolean }) {
  if (isLoading) {
    return <Spinner />;
  }

  return (
    <section>
      <h2>Users</h2>
      {users.length > 0 ? (
        <ul>
          {users.map(user => (
            <li key={user.id}>{user.name}</li>
          ))}
        </ul>
      ) : (
        <p>No users</p>
      )}
    </section>
  );
}
```

三个点：

- `isLoading` 用提前 return，避免在列表里再套一层条件。
- 空数组走三元，既有空状态，也不会渲染 `0`。
- key 用 `user.id`，不用 map 的 index。

## 7. react.dev 原文摘录

react.dev 的 [Rendering Lists](https://react.dev/learn/rendering-lists) 和 [Conditional Rendering](https://react.dev/learn/conditional-rendering) 是这两块的权威说明。整篇全文不适合直接搬运（篇幅和版权），下面只摘录与本文结论直接相关的原文，完整内容点链接看。

**关于 key 的作用：**

> Keys tell React which array item each component corresponds to, so that it can match them up later. This becomes important if your array items can move (e.g. due to sorting), get inserted, or get deleted.

**关于 index 和随机 key：**

> You might be tempted to use an item’s index in the array as its key. In fact, that’s what React will use if you don’t specify a key at all. But the order in which you render items will change over time if an item is inserted, deleted, or if the array gets reordered. Index as a key often leads to subtle and confusing bugs.
>
> Similarly, do not generate keys on the fly, e.g. with `key={Math.random()}`. This will cause keys to never match up between renders, leading to all your components and DOM being recreated every time. Not only is this slow, but it will also lose any user input inside the list items. Instead, use a stable ID based on the data.
>
> Note that your components won’t receive `key` as a prop. It’s only used as a hint by React itself. If your component needs an ID, you have to pass it as a separate prop.

**关于 `&&` 左边的数字：**

> Don’t put numbers on the left side of `&&`. To test the condition, JavaScript converts the left side to a boolean automatically. However, if the left side is `0`, then the whole expression gets that value (`0`), and React will happily render `0` rather than nothing.
>
> To fix it, make the left side a boolean: `messageCount > 0 && <p>New messages</p>`.

## 8. 实验：三个行为怎么跑出来

- 环境：Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、jsdom 26.1.0。
- 脚本 `lists-conditions.ts` 用 TypeScript strict + `React.createElement` 写组件，避免在 Node 里引入 JSX 编译链；文章里的 TSX 与它等价。
- 每次渲染和点击都用 `act()` 包住，读的是 React 刷新后的真实 DOM。
- key 实验用每一行独立的 `useState` 计数器观察 state 归属；短路实验直接读 `textContent`。

完整输出：

```text
== 短路：0 和 0 长度会被渲染出来 ==
count && ...         -> text="0"
count > 0 && ...     -> text=""
items.length && ...  -> text="0"
items.length > 0 &&  -> text=""

== key 警告 ==
缺 key 警告: true
重复 key 警告: true
唯一 key 警告: false

== 删除第一项后，行 state 跟着谁 ==
index key: B+2, C+0
id key:    B+0, C+0
```

代码与日志：[labs/react-lists](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-lists)。

## 9. checklist

1. `map` 返回的最外层元素必须有 `key`；组件内部写 key 无效。
2. key 在兄弟之间唯一、跨渲染稳定；有 id 用 id。
3. 列表会插入/删除/排序时，不要用 index 当 key。
4. 不要用 `Math.random()`、`Date.now()` 生成 key。
5. key 不会传给组件；业务 id 另传 prop。
6. 条件渲染三选一：提前 return、三元、`&&`。
7. `&&` 左边必须是布尔：`count > 0`、`items.length > 0`、`name.length > 0`。
8. 空列表用三元给空状态，不要用 `items.length && ...`。
9. 分支多了用变量或子组件，别叠三元。
10. 列表项组件定义在组件外部，避免每次渲染都创建新组件类型导致整列重挂载。

## 10. 参考

- react.dev：[Rendering Lists](https://react.dev/learn/rendering-lists)
- react.dev：[Conditional Rendering](https://react.dev/learn/conditional-rendering)
- MDN：[Logical AND (`&&`)](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Logical_AND)
- 实验代码：[labs/react-lists](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/react-lists)
- 本站：[React 入门 02：useState 与样式](/2026/12/react-basics-02/)
