import './jsdom-env'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { routeTree } from '../src/routeTree.gen'

const router = createRouter({
  routeTree,
  history: createMemoryHistory({ initialEntries: ['/'] }),
})

const root = createRoot(document.getElementById('root')!)

async function navigate(run: () => Promise<unknown>) {
  await act(async () => {
    await run()
  })
}

const text = (id: string) => document.getElementById(id)?.textContent ?? '(missing)'

async function main() {
  await act(async () => {
    root.render(<RouterProvider router={router} />)
  })

  console.log('== 渲染与嵌套路由 ==')
  console.log(`/ -> ${text('home')}`)

  const t0 = performance.now()
  await navigate(() => router.navigate({ to: '/posts/$postId', params: { postId: '42' } }))
  const firstNav = Math.round(performance.now() - t0)
  console.log(`/posts/42 -> ${text('post-title')}, ${text('post-param')}`)
  console.log(`首次导航耗时: ${firstNav}ms（父 loader 与子 loader 各 60ms 并行；串行约 120ms）`)
  console.log(`父 loader 耗时: ${text('posts-loader-ms')}, 子 loader 耗时: ${text('post-loader-ms')}`)

  const layoutEl = document.getElementById('posts-layout')
  const rootLayoutEl = document.getElementById('root-layout')
  const loadedAtBefore = text('posts-loaded-at')

  const t1 = performance.now()
  await navigate(() => router.navigate({ to: '/posts/$postId', params: { postId: '43' } }))
  const secondNav = Math.round(performance.now() - t1)
  console.log(`/posts/43 -> ${text('post-title')}, 第二次导航耗时: ${secondNav}ms`)
  console.log(`父布局 DOM 复用: ${document.getElementById('posts-layout') === layoutEl}, 根布局 DOM 复用: ${document.getElementById('root-layout') === rootLayoutEl}`)
  console.log(`父 loader 未重跑: ${text('posts-loaded-at') === loadedAtBefore}`)

  console.log('\n== search params 校验（Zod .catch 回退）==')
  await navigate(() => router.navigate({ to: '/posts' }))
  console.log(`/posts -> ${text('posts-search')}`)
  await navigate(() => router.navigate({ to: '/posts', search: { page: 3, sort: 'price' } }))
  console.log(`/posts?page=3&sort=price -> ${text('posts-search')}`)
  await navigate(() => router.navigate({
    to: '/posts',
    search: { page: 'abc', sort: 'hot' } as never,
  }))
  console.log(`/posts?page=abc&sort=hot -> ${text('posts-search')}（非法值回退默认）`)

  console.log('\n== 404 与 splat ==')
  await navigate(() => router.navigate({ to: '/missing' as never }))
  console.log(`/missing -> ${text('not-found')}`)
  await navigate(() => router.navigate({ to: '/files/$', params: { _splat: 'docs/readme.txt' } }))
  console.log(`/files/docs/readme.txt -> ${text('files-splat')}`)
}

await main()
