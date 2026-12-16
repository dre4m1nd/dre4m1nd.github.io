# react-lists-lab

「React 入门 03：列表 key 与条件渲染」的可复现实验。
配套文章：[React 入门 03](/2026/12/react-basics-03/)。

用 React 19 + jsdom 验证三件事：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 短路的数字陷阱 | 5 | `count && ...` 与 `items.length && ...` 在 0 时渲染出文本 `0`；`> 0` 后为空 |
| key 警告 | 2、3 | 缺 key、重复 key 的 React 警告；唯一 key 不警告 |
| index key vs id key | 3 | 删掉第一项后，index key 让第二行继承第一行 state（`B+2`），id key 保持 `B+0` |

## 运行

```bash
npm install
npm test
```

`lists-conditions.ts` 是 TypeScript strict，用 `React.createElement` 写组件，避免在 Node 里引入 JSX 编译链；Node 26 原生剥类型直接跑 `node lists-conditions.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0
- 不是浏览器端 benchmark；只验证渲染结果、警告与组件 state 归属。

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
