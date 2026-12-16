# react-hooks-lab

「React 入门 05：常用 Hook 与自定义 Hook」的可复现实验。
配套文章：[React 入门 05](/2026/12/react-basics-05/)。

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| effect 顺序与清理 | 4.1 | 挂载 child→parent，卸载 parent→child |
| 依赖数组 | 4.2 | 内联对象 effect 3 次；useMemo 稳定后 1 次 |
| 闭包 | 4.3 | stale tick 两次只 +1；函数式更新两次 +2 |
| useRef | 7 | 改 ref 不渲染；改 state 才渲染 |
| useContext | 6 | 内联 value 消费者 2 次；useMemo + memo 后 1 次 |
| useLayoutEffect | 5 | layout 先于 passive effect |
| useId | 10 | 唯一、跨渲染稳定 |
| 自定义 Hook | 12 | useToggle / useDebounce / useLocalStorage 的行为 |

## 运行

```bash
npm install
npm test
```

`hooks-lab.ts` 是 TypeScript strict，用 `React.createElement` 写组件，避免在 Node 里引入 JSX 编译链；Node 26 原生剥类型直接跑 `node hooks-lab.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0
- 闭包实验用模块级 tick 函数直接调用，避免定时器抖动；useDebounce 用 40ms 延迟、70ms 等待。

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
