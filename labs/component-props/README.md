# component-props-lab

「React 入门 04：组件封装与 props」的可复现实验。
配套文章：[React 入门 04](/2026/12/react-basics-04/)。

用 React 19 + Vue 3.5 + jsdom 对照组件封装行为：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 默认值与只读 | 2.2、2.3 | 默认参数只接 undefined；`null`/空串不走默认；函数组件 props 冻结；JSX 路径忽略 `defaultProps` |
| 受控 vs 非受控 | 2.5 | 受控输入跟随父 state；`defaultValue` 改 prop 后仍停在旧值 |
| `React.memo` | 2.6 | 普通子组件渲染 2 次，memo 1 次；内联对象 props 让 memo 失效（2 次） |
| children 与 Children API | 2.4 | `Children.count`/`toArray`/`only`；children 作为 prop 的身份与 memo |
| Vue props/slots/emits/attrs | 3 | `defineProps` 默认值、默认/具名 slot、`emit('close')`、父级 class 透传 |
| Vue `v-model` 合同 | 3.2 | `modelValue` + `update:modelValue` 同步输入与父 state |

## 运行

```bash
npm install
npm test
```

`props-compare.ts` 是 TypeScript strict（`npm run typecheck` 跑 `tsc --noEmit`），Node 26 原生剥类型直接跑。React 部分用 `React.createElement` / `jsx` runtime，Vue 部分用运行时 `defineComponent` + render function（文章里的 Vue 代码是等价的 SFC）。

注意：原 CommonJS 脚本是非严格模式，改写冻结的 props 会静默失败（`true|allowed|Ada`）；ESM/TypeScript 模块默认 strict，赋值抛 `TypeError`（`true|TypeError|Ada`）。两种都说明值没改进去。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- Vue 3.5.47
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0
- 不是浏览器 benchmark；只验证 props 行为、渲染次数和 DOM 结果。

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
