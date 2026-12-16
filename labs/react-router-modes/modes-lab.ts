// React Router 8.5.4 + jsdom（TypeScript strict）：declarative vs data mode 的可观测差异
// 运行：node modes-lab.ts

import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})

for (const [key, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  FormData: dom.window.FormData,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// 先建好 jsdom 全局，再加载 React DOM / React Router
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act, useEffect, useRef, useState } = React
const h = React.createElement
const {
  MemoryRouter, Routes, Route, createMemoryRouter, RouterProvider,
  useLoaderData, useRouteError, Form, redirect,
} = await import('react-router')

const sleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function container(id: string): HTMLDivElement {
  const el = document.createElement('div')
  el.id = id
  document.body.appendChild(el)
  return el
}

function byId(id: string): Element | null {
  return document.getElementById(id)
}

async function main(): Promise<void> {
  // ── Declarative：路由只负责匹配，数据在组件里取 ──
  let declarativeRenders = 0
  let declarativeEffects = 0

  function DeclarativePage() {
    const [data, setData] = useState<string | null>(null)
    const renders = useRef(0)
    renders.current += 1
    declarativeRenders = renders.current

    useEffect(() => {
      declarativeEffects += 1
      const id = setTimeout(() => setData('Ada'), 30)
      return () => clearTimeout(id)
    }, [])

    return h('span', { id: 'declarative' }, data ?? 'loading')
  }

  const declRoot = createRoot(container('declarative-root'))
  await act(async () => {
    declRoot.render(h(MemoryRouter, null,
      h(Routes, null,
        h(Route, { path: '*', element: h(DeclarativePage) }))))
  })
  const declInitial = byId('declarative')?.textContent ?? '(none)'
  await act(async () => { await sleep(60) })
  const declFinal = byId('declarative')?.textContent ?? '(none)'

  console.log('== Declarative ==')
  console.log(`首次渲染: ${declInitial}`)
  console.log(`60ms 后: ${declFinal}`)
  console.log(`组件渲染次数: ${declarativeRenders}, effect 次数: ${declarativeEffects}`)
  await act(async () => declRoot.unmount())

  // ── Data：loader 在路由渲染前执行 ──
  let loaderCalls = 0
  let dataRenders = 0

  function DataPage() {
    dataRenders += 1
    const data = useLoaderData() as string
    return h('span', { id: 'data-page' }, data)
  }

  const dataRouter = createMemoryRouter([
    {
      path: '*',
      Component: DataPage,
      loader: async () => {
        loaderCalls += 1
        return 'Ada'
      },
    },
  ], { initialEntries: ['/'] })

  const dataRoot = createRoot(container('data-root'))
  await act(async () => {
    dataRoot.render(h(RouterProvider, { router: dataRouter }))
    await sleep(0)
  })

  console.log('\n== Data ==')
  console.log(`首次可见内容: ${byId('data-page')?.textContent ?? '(not rendered)'}`)
  console.log(`loader 次数: ${loaderCalls}, 组件渲染次数: ${dataRenders}`)
  await act(async () => dataRoot.unmount())

  // ── Data：loader 抛错，errorElement 接住 ──
  function ErrorPage() {
    const error = useRouteError()
    return h('span', { id: 'error-page' },
      error instanceof Error ? error.message : 'unknown')
  }

  const errorRouter = createMemoryRouter([
    {
      path: '/',
      Component: () => h('span', null, 'ok'),
      loader: () => { throw new Error('boom') },
      ErrorBoundary: ErrorPage,
    },
  ], { initialEntries: ['/'] })

  const errorRoot = createRoot(container('error-root'))
  await act(async () => {
    errorRoot.render(h(RouterProvider, { router: errorRouter }))
    await sleep(0)
  })

  console.log('\n== Data ErrorBoundary ==')
  console.log(`错误边界内容: ${byId('error-page')?.textContent ?? '(not rendered)'}`)
  await act(async () => errorRoot.unmount())

  // ── Data：action + 自动 revalidate ──
  let actionCalls = 0
  let stored = 'initial'

  function FormPage() {
    const value = useLoaderData() as string
    return h('div', null,
      h('span', { id: 'form-value' }, value),
      h(Form, { id: 'data-form', method: 'post' },
        h('button', { id: 'save', type: 'submit' }, 'save')))
  }

  const actionRouter = createMemoryRouter([
    {
      path: '/',
      Component: FormPage,
      loader: () => stored,
      action: async () => {
        actionCalls += 1
        stored = 'updated'
        return null
      },
    },
  ], { initialEntries: ['/'] })

  const actionRoot = createRoot(container('action-root'))
  await act(async () => {
    actionRoot.render(h(RouterProvider, { router: actionRouter }))
    await sleep(0)
  })

  await act(async () => {
    const formNode = byId('data-form')
    if (!formNode) throw new Error('#data-form not found')
    formNode.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
    await sleep(20)
  })

  console.log('\n== Data action ==')
  console.log(`action 次数: ${actionCalls}, loader 后内容: ${byId('form-value')?.textContent ?? '(none)'}`)
  await act(async () => actionRoot.unmount())

  // ── Data：loader redirect ──
  const redirectRouter = createMemoryRouter([
    { path: '/', loader: () => { throw redirect('/login') } },
    { path: '/login', Component: () => h('span', { id: 'login' }, 'login page') },
  ], { initialEntries: ['/'] })

  const redirectRoot = createRoot(container('redirect-root'))
  await act(async () => {
    redirectRoot.render(h(RouterProvider, { router: redirectRouter }))
    await sleep(0)
  })

  console.log('\n== Data redirect ==')
  console.log(`当前路径: ${redirectRouter.state.location.pathname}`)
  console.log(`页面内容: ${byId('login')?.textContent ?? '(none)'}`)
  await act(async () => redirectRoot.unmount())
}

await main()
