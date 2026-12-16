# tanstack-query-lab

「React 入门 09：TanStack Query——缓存、失效、竞态与分页，先摸清默认值」的可复现实验。
配套文章：[React 入门 09](/2026/12/tanstack-query/)。

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| 同 key 并发去重 | 3 | 两个组件同挂 → 1 次请求；重挂 → 2 次（staleTime 0） |
| staleTime / gcTime | 4 | 0 重挂重取；2000 读缓存；Infinity vs 'static' 被 invalidate 后 2 次 vs 1 次；gcTime 100ms → 条目消失 |
| 竞态 | 5 | 手写 useEffect 无 abort 被旧响应覆盖（user-1）；useQuery 两个 key 各一份缓存 |
| status × fetchStatus | 6 | `isLoading = isPending && isFetching`；有数据后台刷新时 `isFetching=true` |
| 默认 retry | 7 | 4 次调用，间隔 0 / 1006 / 3015 / 7024 ms，到显示 error 约 7.5s |
| structuralSharing | 7 | 默认：引用相同、渲染 2→2；关掉：新引用、渲染 2→3 |
| queryKey 哈希 | 6 | 对象字段顺序无关；数字 1 与字符串 "1" 不同 key |
| useMutation / 乐观更新 | 8 | 不 invalidate 界面不更新；onMutate 立刻生效，500 回滚 |
| useInfiniteQuery / keepPreviousData | 10 | 三页后 hasNextPage=false；加载中显示旧页 |

## 运行

```bash
npm install
npm test
```

`query-lab.ts` 是 TypeScript strict，用 `React.createElement` 写组件 + `React.act` 驱动，不用 JSX 编译链；Node 26 原生剥类型直接跑 `node query-lab.ts`，`npm run typecheck` 跑 `tsc --noEmit`；文章里的 TSX 与它等价。

## 环境

- Node.js 26.14.0
- React / React DOM 19.3.1
- @tanstack/react-query / query-core 5.108.7
- TypeScript 7.0.2（strict，`tsc --noEmit`）
- jsdom 26.1.0

## 原始输出

`logs/query-results.txt` 是 `npm test` 的完整输出。
