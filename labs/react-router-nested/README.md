# react-router-nested-lab

「React 入门 07：路由、嵌套路由、loader 与 hydrate」的可复现实验。
配套文章：[React 入门 07](/2026/12/react-basics-06/)。

用 React 19.3.1 + React Router 8.5.4 + jsdom 验证四件事：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 路由与嵌套路由 | 2-3 | `/users` index、`/users/:id` 参数、父布局 DOM 复用、导航 pending、404 |
| 并行 loader | 4 | 父子 loader 同时开始，总耗时约 60ms（不是 120ms） |
| hydrateRoot | 5 | SSR HTML 可复用 DOM 节点，hydrate 前无事件、hydrate 后可交互 |
| hydrate 失配 | 5 | 服务端/客户端输出不一致触发 `onRecoverableError` 与回退 |

## 运行

```bash
npm install
npm test
```

## 环境

- Node.js 26.14.0
- TypeScript 7.0.2（strict，`tsc --noEmit`；`routing-lab.ts`，Node 原生跑 `.ts`）
- React / React DOM 19.3.1
- React Router 8.5.4
- jsdom 26.1.0

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
