---
title: React 入门 09：TanStack Query——缓存、失效、竞态与分页，先摸清默认值
date: 2026-12-15 23:46:12
description: 把「服务端状态」交给缓存层：@tanstack/react-query 5.108.7 + React 19.3.1 + jsdom 实测。两个组件同 key 只发 1 次请求；staleTime 0 重挂就重取、2000 读缓存；staleTime Infinity 被 invalidate 仍重取、static 不重取；默认 retry 3 次把一次失败拖到 7.5 秒才显示 error；structuralSharing 让引用不变、渲染 2→2；乐观更新立刻生效、500 回滚；useInfiniteQuery 翻三页 hasNextPage 归 false、keepPreviousData 期间显示旧页。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - TanStack Query
  - React
cover: /img/2026/12/tanstack-query.jpg
---

> 这是「React 入门」专栏的第 9 篇，上一篇是 [TanStack Router：文件即路由，类型一路推到底](/2026/12/tanstack-router/)。
>
> [05 常用 Hook](/2026/12/react-basics-05/) 里手写过 `useFetch`：`fetch` + `AbortController` + cleanup，能解决「拿到数据」和「旧请求别覆盖新数据」。但组件一多就会撞上另外六件事：同一份数据两处各拉一次、切回来又要重拉、失败没人重试、后台刷新、卸载后缓存怎么回收、改完数据列表不更新。
>
> 官方名是 **TanStack Query**（v5 起不再叫 React Query），React 的适配包仍叫 `@tanstack/react-query`。这篇用 React 19.3.1 + @tanstack/react-query 5.108.7 + jsdom 26.1.0 把上面六件事逐个跑出数字：2 个组件同 key 只发 1 次请求；`staleTime` 0 重挂载就重取、2000 只取 1 次；被 invalidate 时 `Infinity` 仍重取、`'static'` 不重取；默认 retry 3 次把一次失败拖到 7.5 秒才显示 error；`structuralSharing` 让 refetch 返回相同内容时缓存引用不变、渲染次数 2→2；乐观更新点下立刻生效、服务端 500 回滚；`useInfiniteQuery` 三页拉完 `hasNextPage` 归 false，`keepPreviousData` 加载中显示旧页。

## 1. 结论先行

| 要解决的问题 | 手写 `useFetch`（05 篇） | TanStack Query |
| --- | --- | --- |
| 同一数据两处用 | 各拉一次 | 同 key 并发只发 1 次 |
| 切回来 | 重新拉或自己做缓存 | 按 `staleTime` 判定 |
| 切 key 竞态 | 自己 `abort` | 每个 key 一份缓存，互不覆盖 |
| 失败重试 | 自己写 | 默认 3 次指数退避 |
| 后台刷新 | 自己订阅 focus / online | 内置（挂载、聚焦、重连） |
| 改完数据 | 手动重拉 | `invalidateQueries` |
| 卸载后 | 无缓存 | 默认 5 分钟 gc |
| 分页 | 自己拼 | `useInfiniteQuery` + `getNextPageParam` |

三条判断：

1. **TanStack Query 是「服务端状态」的缓存层，不是全局状态库。** 它管的是「这份数据从哪来、什么时候过期、谁在等它」，不是「应用当前选了什么 tab」。
2. **`queryKey` 是缓存主键，不是依赖数组。** 同一 key 共享一份缓存，key 变就是另一份；实测筛选条件进 key 后切换触发 2 次请求（`done`、`todo` 各取一次）、显示 `todo=>数据:todo`。漏字段就会把两个筛选条件当成同一份缓存。
3. **默认值是激进但合理的，不知道就会以为没生效。** `staleTime` 默认 0（缓存数据立刻算过期）、`retry` 默认 3 次、`gcTime` 默认 5 分钟、`structuralSharing` 默认开。

## 2. 实验环境与最小用法

```bash
npm install @tanstack/react-query
```

实测版本：`@tanstack/react-query` 5.108.7、`@tanstack/query-core` 5.108.7、React 19.3.1、jsdom 26.1.0、Node 26.14.0、TypeScript 7.0.2（strict，`tsc --noEmit`，脚本 `query-lab.ts`）。

最小接入：一个 `QueryClient`，一层 `QueryClientProvider`，组件里 `useQuery`：

```tsx
const qc = new QueryClient();

<QueryClientProvider client={qc}>
  <User id={1} />
</QueryClientProvider>

interface UserData {
  name: string;
}

function User({ id }: { id: number }) {
  const { data, isPending } = useQuery({
    queryKey: ['user', id],
    queryFn: () => fetch(`/api/users/${id}`).then(r => r.json() as Promise<UserData>),
  });
  if (isPending) return <span>loading</span>;
  return <span>{data.name}</span>;
}
```

`queryClient` 要在组件外建一次，或在 `useState(() => new QueryClient())` 里建。每次 render 新建会让缓存每次清空。

## 3. 差别一：同 key 并发只发一次请求

两个组件同时挂载，`queryKey` 都是 `['user', 1]`，`queryFn` 里数调用次数：

```tsx
function User({ id }: { id: string }) {
  const { data, isPending } = useQuery({ queryKey: ['user', 1], queryFn });
  return <span>{id}:{isPending ? 'loading' : data?.name}</span>;
}
// <User id="A" /> 和 <User id="B" /> 同时挂
```

实测输出：

```
=== 1. 两个组件同时挂同一 queryKey：发几次请求
  fetch 调用次数 = 1（期望 1）
  DOM = A:小明B:小明
  卸载后重挂，fetch 调用次数 = 2（默认 staleTime=0 → 再取一次）
```

**两个组件只发了 1 次请求**，两边拿到的是同一份结果。缓存层的去重是请求级别的：同 key 的在途请求只发一次，后来者订阅同一个 promise。

接着把两个组件卸载再挂一个新的（同 key）：请求次数变成 2。因为默认 `staleTime` 是 0——缓存数据**立刻算过期**，重新挂载时只要数据是 stale 就会后台重取，而不是「有缓存就不发请求」。

## 4. 差别二：缓存命中与 staleTime

`staleTime` 决定「数据有多久算新鲜」，而不是「数据多久后被删」（那是 `gcTime`）。分别设 0 / 2000 / Infinity，挂载→卸载→再挂载：

```
=== 2. staleTime：读缓存还是重新请求
  staleTime=0        首次=data=1 重挂=data=2 fetch 次数=2
  staleTime=2000     首次=data=1 重挂=data=1 fetch 次数=1
  staleTime=Infinity 首次=data=1 重挂=data=1 fetch 次数=1
```

- `staleTime=0`：第二次挂载重新请求，拿到 `data=2`
- `staleTime=2000`：2000ms 内重挂直接读缓存，请求次数 1
- `staleTime=Infinity`：永不因过期而重取

**`Infinity` 和 `'static'` 不是一回事**（v5 的差异）：`Infinity` 只是不因过期重取，但手动 `invalidateQueries` 仍然会让它重取；`'static'` 连手动失效都不理。

```
staleTime=Infinity invalidate 后 fetch 次数=2（>1 说明手动失效仍生效）
staleTime=static   invalidate 后 fetch 次数=1（>1 说明手动失效仍生效）
```

这正好对应两种数据：用户权限、功能开关这种「运行期间不会变、但登录时换人」的，用 `Infinity` 或 `'static'`；普通接口数据用 0 到几十秒的 `staleTime`，让过期即后台刷新。

`gcTime` 管的是「没有活跃订阅后缓存留多久」。默认 5 分钟，实验里设 100ms：

```
  卸载瞬间缓存条目数 = 1
  gcTime=100ms、300ms 后缓存条目数 = 0
```

**卸载不清缓存**（不然切页回来全凉了）；只有超过 `gcTime` 没组件订阅才回收。

## 5. 差别三：竞态不用自己 abort

05 篇的 `useFetch` 用 `AbortController` 处理「旧请求后到」。常见错误是忘了 abort：

```tsx
function Manual({ id }: { id: number }) {
  const [data, setData] = useState<string | null>(null);
  useEffect(() => {
    void fakeFetch(id).then(setData);   // 没 abort，旧响应仍然 setState
  }, [id]);
  return <span>{String(data)}</span>;
}
```

请求 1 慢（60ms）、请求 2 快（10ms），先挂 id=1 再切 id=2：

```
  手写 useEffect（无 abort）最终显示 = user-1（旧请求后到，覆盖了新数据）
```

而 `useQuery` 把 id 放进 key：

```
  useQuery（key 带 id）最终显示 = user-2（两个 key 各自一份缓存）
  缓存里同时存在 = [race-user:1, race-user:2]
  切回 id=1 立刻显示 = user-1（读缓存，不重新请求）
```

**每个 key 一份缓存，天然没有「旧响应覆盖新响应」**——两个请求的结果各写各的缓存条目。切回 id=1 也不需要重新请求，直接读缓存（`staleTime` 默认 0，会同时在后台再刷一次；这里读回的是缓存值）。

## 6. status × fetchStatus：isLoading 什么时候是 true

TanStack Query 有两个独立状态字段：`status`（数据本身：`pending` / `error` / `success`）和 `fetchStatus`（当前有没有在取：`fetching` / `idle` / `paused`）。实测同一 query 的完整序列：

```
  status=pending fetchStatus=fetching isLoading=true  isFetching=true
  status=success fetchStatus=idle     isLoading=false isFetching=false
  status=success fetchStatus=fetching isLoading=false isFetching=true
  status=success fetchStatus=idle     isLoading=false isFetching=false
```

第三行是「已有数据、后台刷新」的时刻：**`isLoading` 是 false，`isFetching` 是 true**。`isLoading` 的定义是 `isPending && isFetching`——只有「还没数据且在取」才算加载中。想显示「刷新中」的小转圈要用 `isFetching`，别用 `isLoading`，否则第二次取数据时页面不显示刷新状态。

## 7. 默认值会咬人：retry 3 次、5 分钟 gc、structuralSharing

**失败重试**：默认 `retry` 是 3，退避从 1 秒开始每次翻倍（最多 30 秒）。一个总是失败的 `queryFn`：

```
  默认 retry：fetch 调用 4 次，时间戳差 = 0 / 1006 / 3015 / 7024 ms
  首次失败到页面显示 error 共 7503ms，页面 = error:boom
  retry:false：fetch 调用 1 次，页面 = error
```

**默认要重试 3 次（共 4 次请求），一次失败要 7.5 秒才显示 error。** 对 4xx 不该重试——用 `retry: (failureCount, error) => ...` 判断状态码，或者对明确不可恢复的错误设 `retry: false`。

**structuralSharing**：refetch 返回同样内容时，默认会把新结果和旧结果逐层比较，内容相同就复用旧引用：

```
  structuralSharing 默认开        queryFn 产出 2 个新对象；refetch 后缓存引用相同=true；渲染次数 2→2
  structuralSharing:false      queryFn 产出 4 个新对象；refetch 后缓存引用相同=false；渲染次数 2→3
```

两次 `queryFn` 都返回了**新对象**（`JSON.parse` 每次都是新引用），但默认开时缓存里的引用和 refetch 前相同，组件渲染次数保持 2（没重渲染）；关掉后引用变化，渲染 3 次。

这条只对 JSON 兼容的值有效：`Date`、`Map`、类实例永远算「变了」。有非 JSON 返回值时自己传 `structuralSharing: (oldData, newData) => ...`。

## 8. 变更：useMutation + invalidateQueries + 乐观更新

**改完数据不 invalidate，UI 不会自己变**：

```
  初始 = [a,b], GET 次数=1
  mutate 后（onSuccess invalidate）= [a,b,c], GET 次数=2
  不 invalidate：后端已加 b，UI = [a]
```

`useMutation` 的 `mutationFn` 跑完后，在 `onSuccess` 里 `queryClient.invalidateQueries({ queryKey: ['todos'] })` 才会让相关 query 重新取。不写这一步，后端已经改了，界面还停在旧数据。

**乐观更新**（`onMutate` 先改缓存，`onError` 回滚）：

```tsx
useMutation({
  mutationFn: (text: string) => api.addTodo(text),
  onMutate: async (text) => {
    await qc.cancelQueries({ queryKey: ['todos'] });
    const prev = qc.getQueryData<string[]>(['todos']) ?? [];
    qc.setQueryData(['todos'], [...prev, text]);
    return { prev };
  },
  onError: (_e, _t, ctx) => {
    if (ctx) qc.setQueryData(['todos'], ctx.prev);
  },
  onSettled: () => qc.invalidateQueries({ queryKey: ['todos'] }),
});
```

```
  乐观更新：点下立刻 UI = [a,b]
  服务端返回 500 → 回滚后 UI = [a]
```

点下立刻看到 `[a,b]`，服务端 500 后回到 `[a]`。三个回调的分工：`onMutate` 改缓存并返回快照，`onError` 用快照回滚，`onSettled` 无论成败都 invalidate 一次对齐服务器。

## 9. 和路由 loader 怎么分工

[06 篇](/2026/12/react-router-modes/) 和 [07 篇](/2026/12/react-basics-06/) 的 loader 是**路由级、渲染前**取数：进页面前就有数据，首屏不闪 loading。TanStack Query 是**客户端缓存层**：组件挂载、数据过期、后台刷新都归它。

两者不冲突，组合用法是 loader 里 prefetch，组件里 `useQuery` 读缓存：

```tsx
// 路由 loader：渲染前把数据放进缓存（不阻塞的话就 prefetchQuery）
loader: ({ params, context: { queryClient } }) =>
  queryClient.ensureQueryData(userQueryOptions(params.id))

// 组件：同一个 key，直接命中缓存
function User({ id }: { id: string }) {
  const { data } = useQuery(userQueryOptions(id));
  ...
}
```

`ensureQueryData` 会等数据并返回（想阻塞导航用这个）；`prefetchQuery` 只预热不等结果。key 必须是同一个（建议用 `queryOptions()` 把 key 和 queryFn 一起导出，避免两处手写 key 不一致）。

## 10. 分页：useInfiniteQuery 与 keepPreviousData

`useInfiniteQuery` 用 `getNextPageParam` 从上一页结果里取下一页参数，`data.pages` 是每页结果的数组：

```tsx
interface PageData {
  items: number[];
  next?: number;
}

const q = useInfiniteQuery({
  queryKey: ['inf'],
  queryFn: ({ pageParam }) => fetchPage(pageParam),   // pageParam 来自 getNextPageParam
  initialPageParam: 0,
  getNextPageParam: (lastPage) => lastPage.next,     // 返回 undefined 表示没有下一页
});
```

实测三页数据（每页 3 条 + next）：

```
  第 1 页：pages=1 items=[1,2,3] hasNext=true fetchingNext=false
  第 2 页：pages=2 items=[1,2,3,4,5,6] hasNext=true fetchingNext=false
  第 3 页：pages=3 items=[1,2,3,4,5,6,7] hasNext=false fetchingNext=false
  loader 收到的 pageParam = [0, 1, 2]
```

**`getNextPageParam` 返回 `undefined`/`null` 时 `hasNextPage` 变 false**，第 3 页只有 1 条也照常合并。注意 v5 强制要求 `initialPageParam`，不传会直接报错——这是 v4 升级 v5 最常见的迁移点。

换页时不想闪 loading，用 `placeholderData: keepPreviousData`：

```
  第 1 页加载完成：当前:ab
  切到第 2 页（还在加载）：旧:ab
  第 2 页加载完成：当前:cd
```

加载中显示上一页的 `ab`（`isPlaceholderData=true`），`isPending` 不会变 true。v5 里 `keepPreviousData` 不是独立顶层选项，要写成 `placeholderData: keepPreviousData`。

## 11. 常见坑与选型

1. **`queryKey` 漏字段**：筛选条件、用户 id 不进 key，切了筛选还会显示旧 key 的缓存。key 是缓存主键，不是「和 useEffect 一样的依赖数组」——不需要它去触发请求，它本身就是身份。
2. **`queryFn` 里不能有副作用式的 setState**：它应该是纯取数函数。组件状态用 `select` 派生或用 `useState` 单独管。
3. **组件内每次 render 新建 `QueryClient`**：缓存整棵子树每次重建，等于没用缓存。提到模块级或在 `useState(() => new QueryClient())` 里建一次。
4. **`isLoading` 还是 `isFetching`**：`isLoading` 只在「没数据 + 在取」时为真；已有数据后台刷新时是 `isFetching` 为真、`isLoading` 为假。
5. **失败默认重试 3 次**：不配置的话，UI 要等约 7.5 秒才看到 error。业务错误（401/404）应在 `retry` 函数里短路，不要重试。
6. **只缓存 JSON 兼容的值**：`Date`、类实例、函数让 `structuralSharing` 失效，要么转成 JSON 再存，要么自定义合并函数。
7. **乐观更新要回滚**：不写 `onError` 回滚，服务端失败后界面停留在假数据上。

**选型**：客户端组件里取数（列表、详情、表单选项、轮询）用 TanStack Query；路由首屏取数与导航阻塞用 loader（两者组合）；纯 UI 状态（弹窗开合、当前 tab）别放进 Query，它管的是服务端状态。

## 12. 重点总结

- **TanStack Query 是服务端状态缓存层**：同 key 并发 1 次请求；每个 key 一份缓存互不覆盖（实测 2 个 key 同时存在，切回立刻读缓存）。
- **`staleTime` 与 `gcTime` 不是一回事**：前者管数据多久算新鲜（默认 0，重挂即重取），后者管无订阅后缓存留多久（默认 5 分钟，100ms 时 300ms 后条目消失）。
- **`Infinity` 与 `'static'`**：invalidate 时 `Infinity` 仍重取（fetch 2 次），`'static'` 不重取（1 次）。
- **`status` 与 `fetchStatus` 独立**：`isLoading = isPending && isFetching`，有数据后台刷新时是 `isFetching`。
- **默认重试 3 次、退避 1/2/4 秒**：一次失败到显示 error 约 7.5 秒（时间戳差 0 / 1006 / 3015 / 7024 ms）。
- **structuralSharing 默认开**：refetch 返回同样内容时引用不变（渲染 2→2），关掉后变新引用（渲染 2→3）。
- **改完数据要 invalidate**：不 invalidate 界面停在旧数据；乐观更新在 `onMutate` 改缓存、`onError` 回滚、`onSettled` 对齐。
- **分页**：`useInfiniteQuery` 靠 `getNextPageParam` 返回 `undefined` 让 `hasNextPage` 归 false（实测三页）；换页用 `placeholderData: keepPreviousData` 保留旧页。

## 13. 参考

- [TanStack Query 官方文档：Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)
- [TanStack Query 官方文档：Queries](https://tanstack.com/query/latest/docs/framework/react/guides/queries)
- [TanStack Query 官方文档：Query Keys](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys)
- [TanStack Query 官方文档：Query Retries](https://tanstack.com/query/latest/docs/framework/react/guides/query-retries)
- [TanStack Query 官方文档：Paginated / Infinite Queries](https://tanstack.com/query/latest/docs/framework/react/guides/paginated-queries)
- [TanStack Query 官方文档：Infinite Queries](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)
- [TanStack Query 官方文档：Optimistic Updates](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates)
- 本站：[React 入门 05：常用 Hook 全解与自定义 Hook](/2026/12/react-basics-05/)
- 本站：[React 入门 08：TanStack Router——文件即路由，类型一路推到底](/2026/12/tanstack-router/)
- 实验代码与原始输出：[labs/tanstack-query](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/tanstack-query)
