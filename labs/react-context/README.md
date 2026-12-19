# react-context-lab

「React 入门 11：Context 换主题——不一层层传 props，怎么让消费组件只在该更新时更新」的可复现实验。
配套文章：[React 入门 11](/2026/12/react-context/)。

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| props 钻取 | 2 | 5 层组件切换两次主题，5 个组件各渲染 3 次，共 15 次 |
| Context 消费范围 | 3 | Provider 渲染 3 次，中间 layout / toolbar / 静态文本各 1 次，两个消费者各 3 次 |
| value 身份 | 4 | 无关 tick 改两次：内联对象消费者 1→3（+2），useMemo 稳定 value 1→1（+0） |
| 切换主题保留 state | 5 | 子组件计数为 2，切主题后计数仍为 2（没有重新挂载） |
| 默认值与守卫 Hook | 6 | Provider 外读默认值 `light`；严格 Hook 抛错「useTheme 必须在 ThemeProvider 内使用」 |

## 运行

```bash
npm install
npm test
```

`context-lab.ts` 是 TypeScript strict，用 `React.createElement` 写组件，Node 26 原生剥类型直接跑 `node context-lab.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
