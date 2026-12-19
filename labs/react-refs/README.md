# react-refs-lab

「React 入门 12：useRef 的三个日常用途——聚焦、滚动、存定时器（和上一次的值）」的可复现实验。
配套文章：[React 入门 12](/2026/12/react-refs/)。

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 聚焦输入框 | 2 | 挂载后自动聚焦、失焦后按钮重新聚焦；组件渲染次数 1→1 |
| 滚动到底部 | 3 | 消息 1→3 条，`scrollIntoView` 调用 3 次，参数 `smooth` / `end` |
| 存定时器 | 4 | useRef 版渲染 1→1→2；useState 版 1→2→3；卸载清理后回调 0 次 |
| 上一次的值 | 5 | `usePrevious` 显示 `(空)→A → A→B → B→C`，渲染 3 次 |
| 初始化表达式 | 6 | `useRef(++initCalls)` 渲染 3 次执行 3 次，但 `ref.current` 始终 1 |

## 运行

```bash
npm install
npm test
```

`refs-lab.ts` 是 TypeScript strict，用 `React.createElement` 写组件，Node 26 原生剥类型直接跑 `node refs-lab.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0（`scrollIntoView` 用桩记录调用参数）

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
