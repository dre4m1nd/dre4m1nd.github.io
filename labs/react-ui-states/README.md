# react-ui-states-lab

「React 入门 13：加载中、出错、没数据——三种页面状态怎么写才不漏」的可复现实验。
配套文章：[React 入门 13](/2026/12/react-ui-states/)。

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 四态条件渲染 | 2 | loading / error / empty / success 一次只显示一种；布尔写法 loading+空数组同时出现 2 条提示 |
| Error Boundary | 3 | 渲染抛错被接住、`componentDidCatch` 1 次、点重试恢复正常 |
| 事件处理错误 | 3 | 点击抛错时 boundary fallback 不出现，window error 1 次 |
| Suspense + lazy 成功 | 4 | 挂载瞬间 fallback，70ms 后内容出现、fallback 消失 |
| Suspense + lazy 失败 | 4 | 挂载瞬间 fallback，60ms 后由 ErrorBoundary 显示「chunk 下载失败」 |

## 运行

```bash
npm install
npm test
```

`ui-states-lab.ts` 是 TypeScript strict，用 `React.createElement` 写组件，Node 26 原生剥类型直接跑 `node ui-states-lab.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
