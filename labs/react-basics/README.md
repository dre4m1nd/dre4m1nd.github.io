# react-basics-lab

「React 入门 02：className、内联样式与 useState」的可复现实验。
配套文章：[React 入门 02](/2026/12/react-basics-02/)。

用 React 19 + jsdom 把四个初学者最常见的疑惑跑成可观测输出：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 直接值 vs 函数式更新 | 3.2 | 一次点击里连调 3 次 `setCount(count+1)` 只 +1；`setCount(c => c+1)` 才 +3 |
| 对象 state 可变性 | 3.3 | 原地改字段再 set 同一引用不触发渲染；换新对象才更新 |
| 派生 vs 冗余 state | 4 | 派生值随源 state 更新；冗余 state 不同步就停在旧值 |
| className / 内联样式 | 2 | 最终 DOM 的 `class` 与 `style` 序列化结果 |

## 运行

```bash
npm install
npm test
```

`react-basics.ts` 是 TypeScript strict，用 `React.createElement` 写组件，避免在 Node 里引入 JSX 编译链；Node 26 原生剥类型直接跑 `node react-basics.ts`，另用 `npm run typecheck`（`tsc --noEmit`）检查类型；文章里的代码是等价的 TSX。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0
- 不是浏览器端 benchmark；只验证状态语义与最终 DOM，数字是渲染次数与文本值。

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
