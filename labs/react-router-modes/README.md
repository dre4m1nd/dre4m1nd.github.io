# react-router-modes-lab

「React 入门 06：React Router 三种模式怎么选」的可复现实验。
配套文章：[React 入门 06](/2026/12/react-router-modes/)。

用 React Router 8.5.4 + jsdom 对照 Declarative 与 Data 模式：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| Declarative 取数 | 2 | 首屏 loading、30ms 后数据、组件渲染 2 次 |
| Data loader | 3 | loader 先于渲染、首屏直接有数据、组件渲染 1 次 |
| Data ErrorBoundary | 3 | loader 抛错由 ErrorBoundary 接住 |
| Data action | 3 | 表单 action 后自动 revalidate |
| Data redirect | 3 | loader 里 throw redirect 改路径 |

Framework 模式是构建期能力（Vite 插件、routes.ts、typegen、代码分割），本文按官方文档说明，不在 jsdom 里模拟脚手架。

## 运行

```bash
npm install
npm test
```

## 环境

- Node.js 26.14.0
- TypeScript 7.0.2（strict，`tsc --noEmit`；`modes-lab.ts`，Node 原生跑 `.ts`）
- React / React DOM 19.3.1
- React Router 8.5.4
- jsdom 26.1.0

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
