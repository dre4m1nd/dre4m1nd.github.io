// React 19 + jsdom + TanStack Query 5（TypeScript strict）：数据请求与缓存的实测实验
// 运行：node query-lab.ts

import { JSDOM } from 'jsdom'
import type { ReactElement } from 'react'
import type { Root } from 'react-dom/client'

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})

for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// 先建好 jsdom 全局，再加载 React DOM / TanStack Query
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const {
  QueryClient, QueryClientProvider, useQuery, useMutation, useInfiniteQuery,
  keepPreviousData, hashKey,
} = await import('@tanstack/react-query')

const h = React.createElement
const sleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}
const act = React.act

interface Mounted {
  el: HTMLDivElement
  root: Root
  text: () => string
  unmount: () => Promise<void>
}

async function mount(element: ReactElement): Promise<Mounted> {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => { root.render(element) })
  return {
    el,
    root,
    text: () => el.textContent ?? '',
    unmount: async () => {
      await act(async () => root.unmount())
      el.remove()
    },
  }
}

// ── 1. 同 key 并发只发一次请求 ──
async function exp1_dedupe(): Promise<void> {
  console.log('\n=== 1. 两个组件同时挂同一 queryKey：发几次请求')
  const fetches: number[] = []
  const qc = new QueryClient()
  const queryFn = async (): Promise<{ name: string }> => {
    fetches.push(1)
    await sleep(30)
    return { name: '小明' }
  }
  function User({ id }: { id: string }) {
    const { data, isPending } = useQuery({ queryKey: ['user', 1], queryFn })
    return h('span', null, `${id}:` + (isPending ? 'loading' : data?.name))
  }
  const m = await mount(h(QueryClientProvider, { client: qc },
    h('div', null, h(User, { id: 'A' }), h(User, { id: 'B' }))))
  await act(async () => { await sleep(80) })
  console.log(`  fetch 调用次数 = ${fetches.length}（期望 1）`)
  console.log(`  DOM = ${m.text()}`)
  await m.unmount()

  // 卸载再挂：默认 staleTime=0，缓存数据已过期，重新挂载会再取
  const m2 = await mount(h(QueryClientProvider, { client: qc }, h(User, { id: 'C' })))
  await act(async () => { await sleep(80) })
  console.log(`  卸载后重挂，fetch 调用次数 = ${fetches.length}（默认 staleTime=0 → 再取一次）`)
  await m2.unmount()
}

// ── 2. staleTime / gcTime / Infinity vs static ──
async function exp2_staleTime(): Promise<void> {
  console.log('\n=== 2. staleTime：读缓存还是重新请求')
  let calls = 0
  const queryFn = async (): Promise<{ v: number }> => {
    calls++
    await sleep(10)
    return { v: calls }
  }

  async function run(staleTime: number): Promise<void> {
    calls = 0
    const qc = new QueryClient()
    function C() {
      const { data } = useQuery({ queryKey: ['k'], queryFn, staleTime })
      return h('span', null, data ? `data=${data.v}` : 'loading')
    }
    let m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
    await act(async () => { await sleep(60) })
    const first = m.text()
    await m.unmount()
    m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
    await act(async () => { await sleep(60) })
    const second = m.text()
    await m.unmount()
    console.log(`  staleTime=${String(staleTime).padEnd(8)} 首次=${first} 重挂=${second} fetch 次数=${calls}`)
  }
  await run(0)
  await run(2000)
  await run(Infinity)

  // Infinity vs static 对被 invalidate 的区别
  const modes: ('static' | number)[] = [Infinity, 'static']
  for (const st of modes) {
    calls = 0
    const qc = new QueryClient()
    function C() {
      const { data } = useQuery({ queryKey: ['k'], queryFn, staleTime: st })
      return h('span', null, data ? `data=${data.v}` : 'loading')
    }
    const m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
    await act(async () => { await sleep(60) })
    await act(async () => { await qc.invalidateQueries({ queryKey: ['k'] }) })
    await act(async () => { await sleep(60) })
    console.log(`  staleTime=${String(st).padEnd(8)} invalidate 后 fetch 次数=${calls}（>1 说明手动失效仍生效）`)
    await m.unmount()
  }

  // gcTime
  {
    calls = 0
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: 100, staleTime: 0 } } })
    function C() {
      const { data } = useQuery({ queryKey: ['k'], queryFn })
      return h('span', null, data ? 'ok' : 'loading')
    }
    const m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
    await act(async () => { await sleep(60) })
    console.log(`  卸载前缓存条目数 = ${qc.getQueryCache().getAll().length}`)
    await m.unmount()
    console.log(`  卸载瞬间缓存条目数 = ${qc.getQueryCache().getAll().length}`)
    await sleep(300)
    console.log(`  gcTime=100ms、300ms 后缓存条目数 = ${qc.getQueryCache().getAll().length}`)
  }
}

// ── 3. 竞态：手写 useEffect vs useQuery 按 key 隔离 ──
async function exp3_race(): Promise<void> {
  console.log('\n=== 3. 快速切换 userId：手写 useEffect vs useQuery')
  const delays: Record<number, number> = { 1: 60, 2: 10 }
  const fakeFetch = async (id: number): Promise<string> => {
    await sleep(delays[id] ?? 0)
    return `user-${id}`
  }

  // 3a. 手写 useEffect 且没写 abort（常见错误）
  function Manual({ id }: { id: number }) {
    const [data, setData] = React.useState<string | null>(null)
    React.useEffect(() => {
      void fakeFetch(id).then(setData)
    }, [id])
    return h('span', null, String(data))
  }
  let m = await mount(h(Manual, { id: 1 }))
  await act(async () => { await sleep(5) })
  await act(async () => { m.root.render(h(Manual, { id: 2 })) })
  await act(async () => { await sleep(120) })
  console.log(`  手写 useEffect（无 abort）最终显示 = ${m.text()}（旧请求后到，覆盖了新数据）`)
  await m.unmount()

  // 3b. useQuery：两个 key 各自缓存
  const qc = new QueryClient()
  function WithQuery({ id }: { id: number }) {
    const { data } = useQuery({ queryKey: ['race-user', id], queryFn: () => fakeFetch(id) })
    return h('span', null, data ?? 'loading')
  }
  m = await mount(h(QueryClientProvider, { client: qc }, h(WithQuery, { id: 1 })))
  await act(async () => { await sleep(5) })
  await act(async () => { m.root.render(h(QueryClientProvider, { client: qc }, h(WithQuery, { id: 2 }))) })
  await act(async () => { await sleep(120) })
  console.log(`  useQuery（key 带 id）最终显示 = ${m.text()}（两个 key 各自一份缓存）`)
  const keys = qc.getQueryCache().getAll().map((q) => q.queryKey.join(':')).sort()
  console.log(`  缓存里同时存在 = [${keys.join(', ')}]`)
  await m.unmount()
  m = await mount(h(QueryClientProvider, { client: qc }, h(WithQuery, { id: 1 })))
  await act(async () => { await sleep(10) })
  console.log(`  切回 id=1 立刻显示 = ${m.text()}（读缓存，不重新请求）`)
  await m.unmount()
}

// ── 4. status × fetchStatus 矩阵 + 默认 retry ──
interface Snapshot {
  status: string
  fetchStatus: string
  isLoading: boolean
  isFetching: boolean
}

async function exp4_states(): Promise<void> {
  console.log('\n=== 4. status 与 fetchStatus：isLoading 什么时候是 true + 默认 retry')
  const snap: Snapshot[] = []
  const qc = new QueryClient()
  const queryFn = async (): Promise<{ n: number }> => {
    await sleep(40)
    return { n: 1 }
  }
  function C() {
    const q = useQuery({ queryKey: ['states'], queryFn, retry: false, staleTime: 200 })
    snap.push({ status: q.status, fetchStatus: q.fetchStatus, isLoading: q.isLoading, isFetching: q.isFetching })
    return h('span', null, q.isPending ? 'pending' : q.isError ? 'error' : `ok:${q.data?.n}`)
  }
  const m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
  await act(async () => { await sleep(80) })
  await act(async () => { void qc.invalidateQueries({ queryKey: ['states'] }) })
  await act(async () => { await sleep(80) })
  await m.unmount()
  await sleep(250)
  console.log(`  卸载 300ms 后（staleTime=200）缓存条目仍在 = ${!!qc.getQueryCache().find({ queryKey: ['states'] })}`)

  const seen: string[] = []
  for (const s of snap) {
    const k = JSON.stringify(s)
    if (seen[seen.length - 1] !== k) seen.push(k)
  }
  for (const k of seen) {
    const s = JSON.parse(k) as Snapshot
    console.log(`  status=${s.status.padEnd(7)} fetchStatus=${s.fetchStatus.padEnd(8)} isLoading=${String(s.isLoading).padEnd(5)} isFetching=${s.isFetching}`)
  }

  // 默认 retry：3 次，指数退避
  const qc2 = new QueryClient()
  const stamps: number[] = []
  const qf2 = async (): Promise<never> => {
    stamps.push(Date.now())
    await sleep(5)
    throw new Error('boom')
  }
  function E() {
    const q = useQuery({ queryKey: ['err'], queryFn: qf2 })
    return h('span', null, q.isError ? `error:${q.error?.message ?? 'unknown'}` : 'pending')
  }
  const t0 = Date.now()
  const mE = await mount(h(QueryClientProvider, { client: qc2 }, h(E)))
  await act(async () => { await sleep(7500) })
  console.log(`  默认 retry：fetch 调用 ${stamps.length} 次，时间戳差 = ${stamps.map((s) => s - (stamps[0] ?? 0)).join(' / ')} ms`)
  console.log(`  首次失败到页面显示 error 共 ${Date.now() - t0}ms，页面 = ${mE.text()}`)
  await mE.unmount()

  // retry:false
  const qc3 = new QueryClient()
  let calls = 0
  function E0() {
    const q = useQuery({
      queryKey: ['err0'],
      queryFn: async (): Promise<never> => { calls++; throw new Error('boom') },
      retry: false,
    })
    return h('span', null, q.isError ? 'error' : 'pending')
  }
  const mE0 = await mount(h(QueryClientProvider, { client: qc3 }, h(E0)))
  await act(async () => { await sleep(150) })
  console.log(`  retry:false：fetch 调用 ${calls} 次，页面 = ${mE0.text()}`)
  await mE0.unmount()
}

// ── 5. structuralSharing：数据没变，引用不变，也不重渲染 ──
interface ListData {
  list: { id: number; name: string }[]
  total: number
}

async function exp5_structuralSharing(): Promise<void> {
  console.log('\n=== 5. structuralSharing：refetch 返回同样内容，引用与渲染次数')
  const payload = JSON.stringify({ list: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], total: 2 })
  let produced = 0
  const queryFn = (): Promise<ListData> => {
    const { promise, resolve } = Promise.withResolvers<ListData>()
    setTimeout(() => {
      produced++
      resolve(JSON.parse(payload) as ListData)
    }, 10)
    return promise
  }

  async function run(label: string, opts: { structuralSharing?: boolean }): Promise<void> {
    const qc = new QueryClient()
    let renders = 0
    function C() {
      renders++
      const { data } = useQuery({ queryKey: ['ss'], queryFn, ...opts })
      return h('span', null, data ? 'ok' : 'loading')
    }
    const m = await mount(h(QueryClientProvider, { client: qc }, h(C)))
    await act(async () => { await sleep(60) })
    const rendersAfterFirst = renders
    const refBefore = qc.getQueryData(['ss'])
    await act(async () => { await qc.invalidateQueries({ queryKey: ['ss'] }) })
    await act(async () => { await sleep(60) })
    const refAfter = qc.getQueryData(['ss'])
    console.log(`  ${label.padEnd(28)} queryFn 产出 ${produced} 个新对象；refetch 后缓存引用相同=${Object.is(refBefore, refAfter)}；渲染次数 ${rendersAfterFirst}→${renders}`)
    await m.unmount()
  }
  await run('structuralSharing 默认开', {})
  await run('structuralSharing:false', { structuralSharing: false })
}

// ── 6. queryKey 是按值哈希的 ──
async function exp6_queryKey(): Promise<void> {
  console.log('\n=== 6. queryKey：数组/对象 key 怎么比较')
  const pairs: [unknown[], unknown[], string][] = [
    [['users', 1], ['users', 1], '同数组'],
    [['users', 1], ['users', '1'], '数字 1 vs 字符串 "1"'],
    [['users', { a: 1, b: 2 }], ['users', { b: 2, a: 1 }], '对象字段顺序不同'],
    [['users', { id: 1 }], ['users', { id: 1 }], '新对象同内容'],
  ]
  for (const [a, b, label] of pairs) {
    console.log(`  ${label.padEnd(22)} hash 相同 = ${hashKey(a) === hashKey(b)}`)
  }
  // 两个筛选条件进 key
  const fetches: unknown[] = []
  const qc = new QueryClient()
  function List({ filter }: { filter: string }) {
    const { data } = useQuery({
      queryKey: ['list', filter],
      queryFn: async ({ queryKey }) => {
        fetches.push(queryKey[1])
        await sleep(10)
        return `数据:${queryKey[1]}`
      },
    })
    return h('span', null, `${filter}=>${data ?? 'loading'}`)
  }
  const m = await mount(h(QueryClientProvider, { client: qc }, h(List, { filter: 'done' })))
  await act(async () => { await sleep(60) })
  await act(async () => { m.root.render(h(QueryClientProvider, { client: qc }, h(List, { filter: 'todo' }))) })
  await act(async () => { await sleep(60) })
  console.log(`  切换筛选条件：fetch 次数 = ${fetches.length}（${fetches.join(', ')}），最终 = ${m.text()}`)
  await m.unmount()
}

// ── 7. useMutation + invalidateQueries + 乐观更新 ──
async function exp7_mutation(): Promise<void> {
  console.log('\n=== 7. useMutation：invalidate 与乐观更新')
  const qc = new QueryClient()
  const items = ['a', 'b']
  let getCalls = 0
  const listFn = async (): Promise<string[]> => {
    getCalls++
    await sleep(20)
    return [...items]
  }

  let mutate: ((text: string) => void) | undefined
  function App() {
    const q = useQuery({ queryKey: ['todos'], queryFn: listFn })
    const m = useMutation({
      mutationFn: async (text: string) => {
        await sleep(30)
        items.push(text)
        return text
      },
      onSuccess: () => qc.invalidateQueries({ queryKey: ['todos'] }),
    })
    mutate = m.mutate
    return h('span', null, `[${(q.data ?? []).join(',')}]`)
  }
  const m = await mount(h(QueryClientProvider, { client: qc }, h(App)))
  await act(async () => { await sleep(60) })
  console.log(`  初始 = ${m.text()}, GET 次数=${getCalls}`)
  await act(async () => {
    if (!mutate) throw new Error('mutate missing')
    mutate('c')
  })
  await act(async () => { await sleep(120) })
  console.log(`  mutate 后（onSuccess invalidate）= ${m.text()}, GET 次数=${getCalls}`)
  await m.unmount()

  // 不 invalidate
  const qc2 = new QueryClient()
  const items2 = ['a']
  let mutate2: ((text: string) => void) | undefined
  function App2() {
    const q = useQuery({
      queryKey: ['todos2'],
      queryFn: async () => {
        await sleep(10)
        return [...items2]
      },
    })
    const m = useMutation({
      mutationFn: async (t: string) => {
        await sleep(10)
        items2.push(t)
      },
    })
    mutate2 = m.mutate
    return h('span', null, `[${(q.data ?? []).join(',')}]`)
  }
  const m2 = await mount(h(QueryClientProvider, { client: qc2 }, h(App2)))
  await act(async () => { await sleep(60) })
  await act(async () => {
    if (!mutate2) throw new Error('mutate2 missing')
    mutate2('b')
  })
  await act(async () => { await sleep(120) })
  console.log(`  不 invalidate：后端已加 b，UI = ${m2.text()}`)
  await m2.unmount()

  // 乐观更新 + 回滚
  const qc3 = new QueryClient()
  const items3 = ['a']
  let mutate3: ((text: string) => void) | undefined
  function App3() {
    const q = useQuery({
      queryKey: ['todos3'],
      queryFn: async () => {
        await sleep(10)
        return [...items3]
      },
    })
    const m = useMutation({
      mutationFn: async (_t: string): Promise<never> => {
        await sleep(60)
        throw new Error('server 500')
      },
      onMutate: async (t: string) => {
        await qc3.cancelQueries({ queryKey: ['todos3'] })
        const prev = qc3.getQueryData<string[]>(['todos3']) ?? []
        qc3.setQueryData(['todos3'], [...prev, t])
        return { prev }
      },
      onError: (_e, _t, ctx) => {
        if (ctx) qc3.setQueryData(['todos3'], ctx.prev)
      },
      onSettled: () => qc3.invalidateQueries({ queryKey: ['todos3'] }),
    })
    mutate3 = m.mutate
    return h('span', null, `[${(q.data ?? []).join(',')}]`)
  }
  const m3 = await mount(h(QueryClientProvider, { client: qc3 }, h(App3)))
  await act(async () => { await sleep(60) })
  await act(async () => {
    if (!mutate3) throw new Error('mutate3 missing')
    mutate3('b')
  })
  await act(async () => { await sleep(20) })
  console.log(`  乐观更新：点下立刻 UI = ${m3.text()}`)
  await act(async () => { await sleep(150) })
  console.log(`  服务端返回 500 → 回滚后 UI = ${m3.text()}`)
  await m3.unmount()
}

// ── 8. useInfiniteQuery + placeholderData(keepPreviousData) ──
interface Page {
  items: number[]
  next?: number
}

async function exp8_infinite(): Promise<void> {
  console.log('\n=== 8. 分页：useInfiniteQuery 与 keepPreviousData')
  const pages: Record<number, Page> = {
    0: { items: [1, 2, 3], next: 1 },
    1: { items: [4, 5, 6], next: 2 },
    2: { items: [7] },
  }
  const qc = new QueryClient()
  const loaders: number[] = []
  let next: (() => Promise<unknown>) | undefined
  function Inf() {
    const q = useInfiniteQuery({
      queryKey: ['inf'],
      queryFn: async ({ pageParam }) => {
        loaders.push(pageParam)
        await sleep(20)
        return pages[pageParam]
      },
      initialPageParam: 0,
      getNextPageParam: (last) => last.next,
    })
    next = q.fetchNextPage
    const flat = q.data?.pages.flatMap((p) => p.items) ?? []
    return h('span', null, `pages=${q.data?.pages.length ?? 0} items=[${flat.join(',')}] hasNext=${q.hasNextPage} fetchingNext=${q.isFetchingNextPage}`)
  }
  const m = await mount(h(QueryClientProvider, { client: qc }, h(Inf)))
  await act(async () => { await sleep(60) })
  console.log(`  第 1 页：${m.text()}`)
  await act(async () => {
    if (!next) throw new Error('fetchNextPage missing')
    await next()
  })
  await act(async () => { await sleep(30) })
  console.log(`  第 2 页：${m.text()}`)
  await act(async () => {
    if (!next) throw new Error('fetchNextPage missing')
    await next()
  })
  await act(async () => { await sleep(30) })
  console.log(`  第 3 页：${m.text()}`)
  console.log(`  loader 收到的 pageParam = [${loaders.join(', ')}]`)
  await m.unmount()

  // keepPreviousData：普通分页查询
  const pageData: Record<number, string[]> = { 1: ['a', 'b'], 2: ['c', 'd'] }
  const qc2 = new QueryClient()
  function Pager({ page }: { page: number }) {
    const q = useQuery({
      queryKey: ['pager', page],
      queryFn: async () => {
        await sleep(60)
        return pageData[page] ?? []
      },
      placeholderData: keepPreviousData,
    })
    return h('span', null, `${q.isPlaceholderData ? '旧' : '当前'}:${(q.data ?? []).join('')}`)
  }
  const m2 = await mount(h(QueryClientProvider, { client: qc2 }, h(Pager, { page: 1 })))
  await act(async () => { await sleep(100) })
  console.log(`  第 1 页加载完成：${m2.text()}`)
  await act(async () => { m2.root.render(h(QueryClientProvider, { client: qc2 }, h(Pager, { page: 2 }))) })
  await act(async () => { await sleep(10) })
  console.log(`  切到第 2 页（还在加载）：${m2.text()}`)
  await act(async () => { await sleep(100) })
  console.log(`  第 2 页加载完成：${m2.text()}`)
  await m2.unmount()
}

await (async () => {
  await exp1_dedupe()
  await exp2_staleTime()
  await exp3_race()
  await exp4_states()
  await exp5_structuralSharing()
  await exp6_queryKey()
  await exp7_mutation()
  await exp8_infinite()
})()
process.exit(0)
