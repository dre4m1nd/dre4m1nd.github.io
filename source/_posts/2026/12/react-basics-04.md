---
title: React 入门 04：组件封装与 props——和 Vue 组件比，差在哪
date: 2026-12-12 14:19:52
description: 组件封装不是把 JSX 抽成函数，而是设计 props、children/slots、事件和状态的边界。同一个 Modal 用 React 与 Vue 各写一遍，再用 React 19 + Vue 3.5 实测：函数组件 props 被冻结（改写无效），默认参数只接 undefined（name=null 仍是 null），React 19 的 JSX 路径忽略 defaultProps（实测 undefined）；受控输入同步到 B，非受控 defaultValue 改 prop 后仍停在 A；React.memo 把父组件重渲染时的子渲染从 2 降到 1，但内联对象 props 又把它打回 2。Vue 侧验证 defineProps 默认值、slot、emit、$attrs 与 v-model；另附 children 的默认插槽、Children API 与 Vue slot 映射。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - Vue
cover: /img/2026/12/component-props.jpg
---

> 这是「React 入门」专栏的第 4 篇，上一篇是 [列表 key 与条件渲染](/2026/12/react-basics-03/)。组件封装不是「把一段 JSX 抽成函数」那么简单，真正要设计的是边界：哪些数据从 props 进，哪些状态留在组件内部，子内容怎么传，事件怎么出，什么时候需要把 state 提上去。
>
> 这篇用同一个 Modal 在 React 和 Vue 各写一遍，再用 React 19.3.1 + Vue 3.5.47 + jsdom 跑几组行为：props 被冻结、默认参数只接 `undefined`、React 19 的 JSX 路径忽略函数组件 `defaultProps`、受控/非受控输入、`React.memo` 的浅比较；Vue 侧验证 `defineProps` 默认值、slot、emit、`$attrs` 和 `v-model`。最后给一张按需求映射的对照表。下一篇是 [常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)。

## 1. 结论先行

| 封装需求 | React | Vue 3 |
| --- | --- | --- |
| 数据入口 | `props`（TS interface） | `defineProps<T>()` |
| 默认值 | 函数参数默认值 | `withDefaults` / runtime props `default` |
| 子内容 | `children` prop | `<slot />` |
| 具名区域 | 单独的 prop（如 `footer`） | 具名 slot `<slot name="footer" />` |
| 事件出口 | 回调 prop（`onClose`） | `defineEmits` + `emit('close')` |
| 双向绑定 | `value` + `onChange` | `v-model` / `defineModel` |
| 属性透传 | 手动 `...rest` | 自动 `$attrs` 落到根元素 |
| 跨层数据 | Context | `provide` / `inject` |
| 暴露实例方法 | `ref` / `useImperativeHandle` | `defineExpose` |
| 逻辑复用 | 自定义 Hook | composable |
| 组件样式 | `className` + CSS Modules/Tailwind | SFC `<style scoped>` |

三句话：

1. **两边的数据流都是单向的**：props 进、事件出。Vue 的 `v-model` 只是 `modelValue` + `update:modelValue` 的语法糖，不是双向绑定到父级变量。
2. **React 用 JavaScript 表达组合，Vue 用模板语法表达组合**：React 的 children 是 prop，Vue 的 slot 是模板插槽；React 的事件是回调 prop，Vue 的事件是显式 emit。
3. **props 都只读**。React 在开发环境冻结 props（实测 `Object.isFrozen(props) === true`），Vue 的 props 是 shallowReadonly；想改数据就通过回调/emit 让父级改。

## 2. React：props 是输入，state 是内部实现

一个可复用的 Modal：

```tsx
import type { ReactNode } from 'react';

type ModalProps = {
  title: string;
  open: boolean;
  size?: 'sm' | 'md';
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
};

export function Modal({
  title,
  open,
  size = 'md',
  onClose,
  children,
  footer,
}: ModalProps) {
  if (!open) {
    return null;
  }

  return (
    <div className={`modal modal--${size}`}>
      <h2>{title}</h2>
      <div className="modal__body">{children}</div>
      {footer != null && <footer>{footer}</footer>}
      <button onClick={onClose}>close</button>
    </div>
  );
}
```

使用：

```tsx
<Modal
  title="Delete project"
  open={open}
  onClose={() => setOpen(false)}
  footer={<button onClick={confirm}>Delete</button>}
>
  <p>This action cannot be undone.</p>
</Modal>
```

### 2.1 props 的类型：必填、可选、联合类型

```tsx
type ButtonProps = {
  variant?: 'primary' | 'secondary';
  size?: 'sm' | 'md';
  loading?: boolean;
  children: ReactNode;
  onClick?: () => void;
};
```

- `variant` 用联合类型，不要用任意 string；调用方写错能在编译期发现。
- 必填的 `children` 写成 `ReactNode`，允许文本、元素、数组、`null`。
- 需要透传原生属性时，用 `ComponentPropsWithoutRef<'button'>` 扩展：

```tsx
type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant?: 'primary' | 'secondary';
};
```

- React 19 里函数组件可以直接接收 `ref` 作为 prop，不再必须包 `forwardRef`；原生元素仍然用 `ComponentPropsWithRef`。

### 2.2 默认值：用参数默认值，不要用 defaultProps

```tsx
function Button({ variant = 'primary', size = 'md' }: ButtonProps) {
  // ...
}
```

ES 默认参数只对 `undefined` 生效：

| 传入 | `name = 'World'` 的结果 |
| --- | --- |
| 不传 / `undefined` | `"World"` |
| `null` | `"null"`（不会走默认值） |
| `''` | `""`（空字符串是有效值） |

实测输出：

```text
未传 name -> "World"
name=null -> "null"
name="" -> ""
```

所以「没传」和「传了 null」是两件事。API 里不要把 `null` 当「缺省」用，除非组件明确处理。

React 19 移除了函数组件的 `defaultProps`（JSX 路径实测直接得到 `undefined`）和 `propTypes`，用默认参数 + TypeScript 代替；类组件的 `defaultProps` 仍然保留。还在写 `Button.defaultProps = ...` 的代码，升级后不会报错，但会静默失效。

### 2.3 props 只读：不要复制、不要改

实测 React 19 开发环境下：

```text
props 冻结/改写结果 -> true|TypeError|Ada
```

`Object.isFrozen(props)` 为 `true`，子组件里 `props.name = 'changed'` 不会改变值（非严格模式静默失败，ESM / TypeScript 模块默认严格模式，赋值抛 `TypeError`）。props 是父级传下来的快照，改它不会通知任何人。

另一个常见错误是把 props 复制进 state：

```tsx
function Input({ initialValue }: { initialValue: string }) {
  // 只在首次渲染生效；之后 initialValue 变了，value 不会跟着变
  const [value, setValue] = useState(initialValue);
  // ...
}
```

要么直接用 props 做受控值，要么用 `key` 重置组件身份：

```tsx
<Input key={userId} initialValue={user.name} />
```

### 2.4 children：默认插槽，也是普通 prop

JSX 的嵌套写法会自动变成 `children` prop：

```tsx
function Card({ title, children }: PropsWithChildren<{ title: string }>) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

<Card title="Profile">
  <p>body</p>
</Card>
```

上面等价于：

```tsx
<Card title="Profile" children={<p>body</p>} />
```

`children` 的特殊之处只在 JSX 语法：写在标签中间的内容会自动放进这个 prop。组件内部它就是普通 prop，可以解构、可以继续往下传、也可以完全不用。

类型上：

- **`ReactNode`**：最宽，文本、数字、元素、数组、`null`、布尔、Portal 都算；适合「任意内容」。
- **`PropsWithChildren<P>`**：给已有 props 自动补上 `children?: ReactNode`。
- **`ReactElement`**：只接受单个元素；需要严格约束时用 `Children.only` 或自己校验。
- **函数**：如果 `children` 是函数，那是你自己定义的 render prop，不是 React 的特殊行为，类型要显式写成 `(value: T) => ReactNode`。

#### 多个子节点与 `React.Children`

```tsx
<Card>
  <Header />
  <Body />
  <Footer />
</Card>
```

这时 `children` 可能是一个数组，也可能不是。React 官方把 children 的数据结构称为 **opaque（不透明）**：不要假设它一定是数组，直接 `children.map` 在只有一个子节点时会报错。需要遍历/转换时用 `React.Children`：

| API | 作用 | 注意 |
| --- | --- | --- |
| `Children.count(children)` | 统计节点数 | `null`、布尔、字符串、数字、元素都算；数组本身不算，数组里的元素算；不会深入 Fragment/元素的子节点 |
| `Children.map(children, fn)` | 遍历并转换 | 返回扁平数组；自动把原 key 和返回元素的 key 组合；不深入 Fragment |
| `Children.forEach(children, fn)` | 只遍历，不返回 | 返回 `undefined`，适合计数/收集 |
| `Children.toArray(children)` | 转成扁平数组 | 会省略 `null`/`undefined`/布尔；会给元素重新计算 key |
| `Children.only(children)` | 断言只有一个元素 | 传数组（哪怕只有一个）也会抛错 |

实测：

```text
children count: 3
toArray length: 3
具名 header/footer: Header/Footer
Children.only(两个元素) 抛错: true
memo wrapper 带 children 的渲染次数: 2
```

三个子节点（两个元素 + 一段文本）被 `count` 计为 3；`toArray` 也是 3；`Children.only` 对两个元素按预期抛错。

但 `React.Children` 在业务组件里**不常见，而且容易写出脆弱的代码**（官方文档自己也这么提醒）。更稳的替代方案：

1. **具名 prop 当插槽**：

```tsx
type CardProps = {
  header: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
};

function Card({ header, footer, children }: CardProps) {
  return (
    <section>
      {header}
      <div>{children}</div>
      {footer != null && <footer>{footer}</footer>}
    </section>
  );
}
```

2. **数据用数组 prop，不塞进 children**：

```tsx
<UserList users={users} />
```

3. **需要子级数据时用 render prop**：

```tsx
<Toggle>
  {on => <span>{on ? 'ON' : 'OFF'}</span>}
</Toggle>
```

#### children 的转发

包装组件通常不需要理解 children，只要原样渲染：

```tsx
type PanelProps = ComponentProps<'section'>;

function Panel({ children, ...rest }: PanelProps) {
  return <section {...rest}>{children}</section>;
}
```

这样 `Panel` 不会耦合子元素的类型，调用方想放什么就放什么。反过来，如果包装组件需要给每个子元素注入 props，`cloneElement` 是最后手段（官方也标注为不常见、易碎）；优先用 Context 或 render prop。

#### children 与 memo、key

`children` 也是 prop，受同样的身份比较影响：

```tsx
const Wrapper = React.memo(function Wrapper({ children }) {
  return <div>{children}</div>;
});

<Wrapper>
  <Child />
</Wrapper>
```

父组件每次渲染，`<Child />` 都是一个新元素对象，`Wrapper` 的 `children` prop 引用变了，`React.memo` 的浅比较失败，Wrapper 仍会重渲染。实测父组件更新一次后，Wrapper 渲染次数从 1 变成 **2**。这不是 bug：要么接受，要么把 children 元素用 `useMemo` 稳定下来，要么把 Wrapper 拆掉。

children 里的数组元素仍然需要 key；`Children.toArray` 会帮你生成稳定的 key，直接 `children.map` 不会。Fragment 需要 key 时写 `<Fragment key={id}>`。

#### children 的坑

- **`children && ...`**：`children` 可能是 `0` 或空字符串；用 `children != null` 或 `Children.count(children) > 0`（呼应第 3 篇的短路陷阱）。
- **不要假设类型**：`children` 可能是字符串、数组、Portal；需要元素时用 `isValidElement` 或 `Children.only`。
- **不要和 `dangerouslySetInnerHTML` 混用**：两者只能选一个。
- **不要在渲染时改 children**：children 是只读输入；需要注入数据就改 API。
- **`cloneElement` 不是首选**：它会破坏组件的封装边界，官方建议用 Context / render prop 替代。

Vue 侧的映射：

| React | Vue |
| --- | --- |
| `children` | 默认 `<slot />` |
| `header` / `footer` prop | 具名 slot `<slot name="header" />` |
| children 函数 | 作用域 slot（scoped slot） |
| `Children.map` / `count` | 没有直接等价物；父级用 `v-for` 或显式数据 prop |
| 数组 children 的 `key` | `v-for` 的 `:key` |

Vue 的 slot 在模板层就把「默认 / 具名 / 作用域」分开了，React 则统一成 props 和函数；两者表达力接近，React 更依赖 JavaScript 组合。

### 2.5 受控与非受控

```tsx
// 受控：值由父级 state 决定
function Controlled({ value, onChange }: {
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <input
      value={value}
      onChange={e => onChange(e.target.value)}
    />
  );
}

// 非受控：只给初始值，后续由 DOM 自己管
function Uncontrolled({ initial }: { initial: string }) {
  return <input defaultValue={initial} />;
}
```

实测：

```text
controlled input=B, state=B
uncontrolled input(改 prop 前)=A, input(改 prop 后)=A, prop=B
```

- 受控输入：输入 `B` 后，父 state 和输入框都是 `B`，单一数据源。
- 非受控输入：父级把 `initial` 改成 `B` 后，输入框仍是 `A`，因为 `defaultValue` 只在挂载时生效。

一个组件要么受控、要么非受控，不要在两种模式间来回切换；需要同时支持时，用 `value === undefined` 判断，并明确警告切换。

### 2.6 React.memo：浅比较 props 的身份

```tsx
const Row = React.memo(function Row({ label }: { label: string }) {
  return <span>{label}</span>;
});
```

实测父组件重渲染一次：

```text
plain 渲染次数: 2
memo 渲染次数: 1
memo + 内联对象 props 渲染次数: 2
```

- 普通子组件跟着父组件重渲染：2 次（首次 + 父级更新）。
- `memo` 子组件在 `label` 不变时跳过：1 次。
- 传内联对象 `config={{ value: 'x' }}` 时，每次父渲染都创建新对象，浅比较失败，memo 又变回 2 次。

优化顺序：先测量，再 memo；对象/函数 props 用 `useMemo`/`useCallback` 稳定身份，或者直接传原始值。React Compiler 能自动做一部分 memo，但不要把它当借口设计不稳定的 props。

### 2.7 封装边界：什么时候把 state 提上去

- **只影响自己**：输入框、展开/收起、 hover，留在组件内部。
- **两个兄弟要共享**：提到共同父组件，通过 props 传值和回调。
- **跨多层传递**：先看是不是 props drilling；是低频依赖（主题、当前用户）用 Context，高频状态不要塞 Context。
- **需要被外部控制**：受控 props（`value`/`onChange`），把 state 的所有权交给调用方。
- **需要重置**：不要手动同步一堆 state，用 `key` 换组件身份。

组件 API 尽量小：必填参数少、布尔开关少、用联合类型表达互斥状态。`isLoading`、`isError`、`isSuccess` 三个布尔能组合出非法状态，换成一个 `status` 联合类型。

## 3. Vue：props、emits、slots 三件套

同一个 Modal 的 Vue 3 单文件组件：

```vue
<script setup lang="ts">
withDefaults(defineProps<{
  title: string;
  open: boolean;
  size?: 'sm' | 'md';
}>(), {
  size: 'md',
});

const emit = defineEmits<{
  close: [];
}>();
</script>

<template>
  <div v-if="open" class="modal" :class="`modal--${size}`">
    <h2>{{ title }}</h2>
    <div class="modal__body">
      <slot />
    </div>
    <footer v-if="$slots.footer">
      <slot name="footer" />
    </footer>
    <button @click="emit('close')">close</button>
  </div>
</template>

<style scoped>
.modal {
  padding: 24px;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
</style>
```

父组件：

```vue
<Modal
  title="Delete project"
  :open="open"
  @close="open = false"
>
  <p>This action cannot be undone.</p>

  <template #footer>
    <button @click="confirm">Delete</button>
  </template>
</Modal>
```

### 3.1 `defineProps` 与默认值

```ts
const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary';
  size?: 'sm' | 'md';
}>(), {
  variant: 'primary',
  size: 'md',
});
```

- `defineProps` 是编译宏，不需要 import；类型参数在编译时生成运行时 props 声明。
- `withDefaults` 处理可选 prop 的默认值；不用 TS 时可以写 runtime props：

```ts
const props = defineProps({
  size: { type: String, default: 'md' },
});
```

- Vue 的 props 是 shallowReadonly，子组件直接改会在开发环境警告；数据要变就 `emit` 让父级改。

### 3.2 `emit` 与 `v-model`

```ts
const emit = defineEmits<{
  close: [];
  change: [value: string];
}>();

emit('close');
emit('change', 'new value');
```

父组件用 `@close`、`@change` 监听。React 里对应的是 `onClose`、`onChange` 回调 prop。

Vue 的 `v-model` 在组件上等价于：

```vue
<Child
  :model-value="value"
  @update:model-value="value = $event"
/>
```

Vue 3.4+ 可以用 `defineModel` 简化：

```vue
<script setup lang="ts">
const model = defineModel<string>({ default: '' });
</script>

<template>
  <input v-model="model" />
</template>
```

React 没有语法糖，写的是：

```tsx
<input value={value} onChange={e => setValue(e.target.value)} />
```

两者本质相同：一个 `value` 输入 + 一个变更回调，只是 Vue 把它包装成了 `v-model`。

### 3.3 slots：默认、具名、作用域

```vue
<!-- 子组件 -->
<slot />
<slot name="footer" />
<slot name="item" :item="item" />
```

```vue
<!-- 父组件 -->
<Modal>
  <p>body</p>
  <template #footer><button>OK</button></template>
  <template #item="{ item }">{{ item.name }}</template>
</Modal>
```

- 默认 slot ≈ React 的 `children`。
- 具名 slot ≈ React 的具名 prop（如 `footer`）。
- 作用域 slot ≈ React 的 render prop / children 函数。
- Vue 的 slot 内容在父级作用域编译，但可以接收子级传出的数据；React 的 render prop 就是显式函数调用。

### 3.4 `$attrs` 与透传

Vue 默认把未声明的属性透传到根元素，`class`/`style` 会合并：

```vue
<!-- 父组件 -->
<Modal class="from-parent" />
```

实测根元素：

```text
modal modal--md from-parent
```

`size` 的默认值 `md`、父级传的 `from-parent` 都出现在 class 上。React 没有自动透传：要么显式接收 `className` 并拼接，要么 `...rest` 展开到根元素。Vue 更省事，但属性落到哪个元素需要心里有数；多根节点或需要关闭透传时：

```vue
<script setup>
defineOptions({ inheritAttrs: false });
</script>

<template>
  <button v-bind="$attrs">...</button>
</template>
```

### 3.5 Vue 的跨层与暴露

- **provide / inject** ≈ React Context：

```ts
provide('theme', theme);
const theme = inject('theme');
```

- **composable** ≈ 自定义 Hook：

```ts
export function useToggle(initial = false) {
  const value = ref(initial);
  const toggle = () => { value.value = !value.value; };
  return { value, toggle };
}
```

- **defineExpose** ≈ React 的 `ref` / `useImperativeHandle`：父组件通过模板 ref 调用子组件显式暴露的方法。

```vue
<script setup>
import { ref } from 'vue';

const inputRef = ref();

function focus() {
  inputRef.value?.focus();
}

defineExpose({ focus });
</script>

<template>
  <input ref="inputRef" />
</template>
```

## 4. 实测：两种封装的行为对照

环境：Node.js 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`）、React / React DOM 19.3.1、Vue 3.5.47、jsdom 26.1.0。完整脚本在 `labs/component-props`（`props-compare.ts`，ESM/TS 模块默认严格模式）。

### 4.1 React props

```text
== React props 默认值与只读 ==
未传 name -> "World"
name=null -> "null"
name="" -> ""
函数组件 defaultProps（JSX） -> "undefined"
defaultProps 警告: false
props 冻结/改写结果 -> true|TypeError|Ada
```

- 默认参数只对 `undefined` 生效；`null` 是显式值。
- React 19 的 JSX 路径不再应用函数组件 `defaultProps`，也不告警；迁移到默认参数。
- props 被冻结，子组件改写无效；`true|TypeError|Ada` 表示「冻结 / 严格模式下赋值抛 TypeError / 值仍是 Ada」。原 CommonJS 非严格脚本会输出 `true|allowed|Ada`（静默失败），两者都说明值没改进去。

```text
== 受控 vs 非受控 ==
controlled input=B, state=B
uncontrolled input(改 prop 前)=A, input(改 prop 后)=A, prop=B
```

受控输入跟随父 state；非受控的 `defaultValue` 只认挂载时的值。

```text
== React.memo 与 props 身份 ==
plain 渲染次数: 2
memo 渲染次数: 1
memo + 内联对象 props 渲染次数: 2

== children 与 Children API ==
children count: 3
toArray length: 3
具名 header/footer: Header/Footer
Children.only(两个元素) 抛错: true
memo wrapper 带 children 的渲染次数: 2
```

`memo` 只做浅比较；内联对象/函数每次都是新引用，优化失效。children 元素也是新引用，所以带 children 的 memo 包装组件仍会重渲染。

### 4.2 Vue props / slots / emits / attrs / v-model

```text
== Vue 3 props / slots / emits / attrs ==
默认 size class: modal modal--md from-parent
默认插槽: body
具名插槽: footer
emit close 次数: 1
v-model 合同: input=B, state=B
```

- `size` 没传时默认 `md`，父级 `class` 自动合并到根元素。
- 默认 slot 和具名 slot 都渲染到对应位置。
- 子组件 `emit('close')` 触发父级 `onClose` 一次。
- `modelValue` + `update:modelValue` 让输入框和父 state 同步到 `B`。

## 5. 差异总结：不是谁更好，是边界怎么表达

| 维度 | React | Vue |
| --- | --- | --- |
| 组件写法 | 函数 + JSX，逻辑和结构都在 JS | SFC：`<template>` / `<script setup>` / `<style scoped>` |
| props 声明 | TS 类型 + 解构 | `defineProps<T>()` 编译宏 |
| 默认值 | 参数默认值 | `withDefaults` / runtime default |
| 子内容 | `children` prop | `<slot />` |
| 具名内容 | 额外 prop | 具名 slot |
| 作用域内容 | render prop / children 函数 | scoped slot |
| 事件 | 回调 prop | `emit` + `@event` |
| 双向绑定 | `value` + `onChange` | `v-model` / `defineModel` |
| 属性透传 | 手动 `...rest` | 默认 `$attrs` 落到根元素 |
| 跨层 | Context | provide / inject |
| 逻辑复用 | 自定义 Hook | composable |
| 样式作用域 | CSS Modules / Tailwind / 命名约定 | `<style scoped>` |
| 状态更新粒度 | 函数组件整体重渲染（Compiler 可优化） | 响应式依赖追踪，细粒度更新 |
| 组件暴露 | `ref` / `useImperativeHandle` | `defineExpose` |
| 学习重点 | JS 表达力、Hooks 规则、生态选型 | 模板语法、响应式、官方全家桶 |

几个实际影响：

- **Vue 的模板约束更多，但组合语法更短**：`v-model`、`@close`、`#footer` 都很紧凑；React 全是 props 和回调，灵活但代码更长。
- **React 的 props 就是普通对象**：可以 spread、解构、传给其他组件；Vue 的 `$attrs` 透传更自动，但属性最终落到哪个 DOM 节点需要确认。
- **React 的组件重渲染是函数整体执行**；Vue 通过响应式依赖追踪更新。两者都能优化，但 React 更依赖 `memo`/`useMemo`/`useCallback` 和状态结构，Vue 更依赖 `computed` 和响应式边界。不要用「Vue 一定更快」或「React 一定更慢」做选型。
- **Vue 的 emit 是显式事件契约**，未声明的事件会落到 `$attrs`；React 的回调只是 prop，没有运行时契约，TypeScript 负责约束。

## 6. 封装 checklist

1. props 必填/可选明确；互斥状态用联合类型，不用多个布尔。
2. 默认值用参数默认值（React）/ `withDefaults`（Vue）；不要依赖 `defaultProps`。
3. props 只读；不要复制进 state，除非明确只用于初始化并配合 `key`。
4. 子内容用 `children` 或 slot；具名区域用 prop 或具名 slot。
5. 事件出口用回调 prop（React）或 `emit`（Vue），不要偷偷改父级数据。
6. 受控/非受控二选一；需要都支持时明确判断和警告。
7. 先用局部 state；共享再提升；跨层低频依赖才用 Context/provide。
8. `memo` 之前先测量；对象/函数 props 要稳定身份。
9. 组件 API 小而明确：少布尔、少隐式行为、少透传。
10. 用 `key` 重置身份，不要手动同步一堆状态。

## 7. 参考

- react.dev：[Passing Props to a Component](https://react.dev/learn/passing-props-to-a-component)
- react.dev：[React 19 Upgrade Guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)（`defaultProps` / `propTypes` 移除）
- react.dev：[Keeping Components Pure](https://react.dev/learn/keeping-components-pure)
- Vue：[Props](https://vuejs.org/guide/components/props.html)、[Events](https://vuejs.org/guide/components/events.html)、[Slots](https://vuejs.org/guide/components/slots.html)
- Vue：[Component v-model](https://vuejs.org/guide/components/v-model.html)、[defineExpose](https://vuejs.org/api/sfc-script-setup.html#defineexpose)
- 实验代码与原始输出：[labs/component-props](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/component-props)
- 本站：[React 入门 03：列表 key 与条件渲染](/2026/12/react-basics-03/)
