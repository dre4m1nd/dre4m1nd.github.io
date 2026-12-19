// React 19.3.1 + jsdom（TypeScript strict）：加载中 / 出错 / 没数据、Error Boundary、Suspense 实验
// 运行：node ui-states-lab.ts

import { JSDOM } from 'jsdom'
import type { ErrorInfo, ReactElement, ReactNode } from 'react'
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

// 先建好 jsdom 全局，再加载 React DOM
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { Suspense, lazy, act, useState } = React
const h = React.createElement

function container(id: string): HTMLDivElement {
  const el = document.createElement('div')
  el.id = id
  document.body.appendChild(el)
  return el
}

function byId(id: string): HTMLElement {
  const node = document.getElementById(id)
  if (!node) throw new Error(`#${id} not found`)
  return node
}

function click(id: string): void {
  byId(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
}

async function render(root: Root, element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element)
  })
}

const sleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'empty' }
  | { status: 'success'; items: string[] }

function StateView({ state }: { state: LoadState }): ReactElement {
  switch (state.status) {
    case 'loading':
      return h('p', { id: 'state-text' }, '加载中…')
    case 'error':
      return h('div', null,
        h('p', { id: 'state-text' }, `加载失败：${state.message}`),
        h('button', { id: 'retry', onClick: () => {} }, '重试'))
    case 'empty':
      return h('p', { id: 'state-text' }, '暂无数据')
    case 'success':
      return h('ul', { id: 'state-list' },
        state.items.map((item) => h('li', { key: item }, item)))
  }
}

interface BoundaryProps {
  children?: ReactNode
  onRetry?: () => void
}

interface BoundaryState {
  message: string | null
}

class ErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { message: null }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { message: error instanceof Error ? error.message : String(error) }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    boundaryCatchCount += 1
    lastErrorInfo = `${error.message} / ${info.componentStack?.trim().split('\n')[0] ?? ''}`
  }

  render(): ReactNode {
    if (this.state.message !== null) {
      return h('div', { id: 'boundary-fallback' },
        h('p', null, `页面出错了：${this.state.message}`),
        this.props.onRetry
          ? h('button', { id: 'boundary-retry', onClick: this.props.onRetry }, '重试')
          : null)
    }
    return this.props.children
  }
}

let boundaryCatchCount = 0
let lastErrorInfo = ''

function Boom(): ReactElement {
  throw new Error('渲染炸了')
}

function EventBoom(): ReactElement {
  return h('button', {
    id: 'event-boom',
    onClick: () => {
      throw new Error('点击炸了')
    },
  }, '点我炸')
}

async function main(): Promise<void> {
  // ── 1. 四态：用联合类型保证一次只显示一种状态 ──
  function RequestDemo(): ReactElement {
    const [state, setState] = useState<LoadState>({ status: 'loading' })
    return h('div', null,
      h('button', { id: 'go-loading', onClick: () => setState({ status: 'loading' }) }, 'loading'),
      h('button', { id: 'go-error', onClick: () => setState({ status: 'error', message: '网络超时' }) }, 'error'),
      h('button', { id: 'go-empty', onClick: () => setState({ status: 'empty' }) }, 'empty'),
      h('button', { id: 'go-success', onClick: () => setState({ status: 'success', items: ['A', 'B'] }) }, 'success'),
      h(StateView, { state }))
  }

  const stateRoot = createRoot(container('state-root'))
  await render(stateRoot, h(RequestDemo))
  const loadingText = byId('state-text').textContent
  const loadingList = document.getElementById('state-list') !== null
  await act(async () => click('go-error'))
  const errorText = byId('state-text').textContent
  const hasRetry = document.getElementById('retry') !== null
  await act(async () => click('go-empty'))
  const emptyText = byId('state-text').textContent
  await act(async () => click('go-success'))
  const successText = byId('state-list').textContent
  await act(async () => click('go-loading'))

  console.log('== 四态条件渲染 ==')
  console.log(`loading: "${loadingText}", 有列表=${loadingList}`)
  console.log(`error: "${errorText}", 有重试按钮=${hasRetry}`)
  console.log(`empty: "${emptyText}"`)
  console.log(`success: "${successText}"`)

  // 错误写法：isLoading + 空数组 → 两个状态同时出现
  function WrongStatusDemo(): ReactElement {
    const isLoading = true
    const items: string[] = []
    return h('div', { id: 'wrong-view' },
      isLoading ? h('p', { id: 'wrong-loading' }, '加载中…') : null,
      !isLoading && items.length === 0 ? h('p', { id: 'wrong-empty' }, '暂无数据') : null,
      // 更常见的写法：没把 loading 排除在空态之外
      items.length === 0 ? h('p', { id: 'wrong-empty-2' }, '暂无数据') : null)
  }
  const wrongRoot = createRoot(container('wrong-root'))
  await render(wrongRoot, h(WrongStatusDemo))
  const wrongStatuses = ['wrong-loading', 'wrong-empty', 'wrong-empty-2']
    .filter((id) => document.getElementById(id) !== null)
  console.log(`布尔写法（loading + 空数组）同时出现的提示: ${wrongStatuses.length} 条 -> ${wrongStatuses.join(', ')}`)
  await act(async () => wrongRoot.unmount())

  // ── 2. Error Boundary：接住渲染错误并支持重试 ──
  function Recoverable(): ReactElement {
    const [shouldThrow, setShouldThrow] = useState(true)
    const [attempt, setAttempt] = useState(0)
    return h(ErrorBoundary, {
      key: attempt,
      onRetry: () => {
        setShouldThrow(false)
        setAttempt((n) => n + 1)
      },
    }, shouldThrow ? h(Boom) : h('p', { id: 'recovered' }, '已恢复正常'))
  }

  const boundaryRoot = createRoot(container('boundary-root'))
  const originalError = console.error
  const consoleErrors: string[] = []
  console.error = (...args: unknown[]) => { consoleErrors.push(args.map(String).join(' ').slice(0, 100)) }
  await render(boundaryRoot, h(Recoverable))
  const fallbackVisible = document.getElementById('boundary-fallback') !== null
  const fallbackText = byId('boundary-fallback').textContent ?? ''
  await act(async () => click('boundary-retry'))
  const recovered = byId('recovered').textContent
  console.error = originalError

  console.log('\n== Error Boundary：渲染错误与重试 ==')
  console.log(`fallback 可见=${fallbackVisible}, 文案="${fallbackText}"`)
  console.log(`componentDidCatch 调用: ${boundaryCatchCount} 次（${lastErrorInfo}）`)
  console.log(`点击重试后: "${recovered}", fallback 消失=${document.getElementById('boundary-fallback') === null}`)
  console.log(`期间 console.error: ${consoleErrors.length} 条（React 开发模式会打印错误堆栈）`)
  await act(async () => boundaryRoot.unmount())

  // 事件处理里的错误：Error Boundary 接不住
  let eventErrors = 0
  const onWindowError = (): void => { eventErrors += 1 }
  dom.window.addEventListener('error', onWindowError)
  const eventRoot = createRoot(container('event-root'))
  const originalConsoleError = console.error
  const eventConsoleErrors: string[] = []
  console.error = (...args: unknown[]) => { eventConsoleErrors.push(args.map(String).join(' ').slice(0, 80)) }
  await render(eventRoot, h(ErrorBoundary, { onRetry: () => {} }, h(EventBoom)))
  await act(async () => {
    try {
      click('event-boom')
    } catch (error) {
      eventErrors += 1
      void error
    }
  })
  await act(async () => { await sleep(10) })
  const eventFallback = document.getElementById('boundary-fallback') !== null
  console.error = originalConsoleError
  dom.window.removeEventListener('error', onWindowError)
  console.log('\n== 事件处理里的错误 ==')
  console.log(`Error Boundary fallback 出现=${eventFallback}（应为 false）`)
  console.log(`捕获到的错误: window error=${eventErrors}, console.error=${eventConsoleErrors.length}`)
  await act(async () => eventRoot.unmount())
  boundaryCatchCount = 0
  lastErrorInfo = ''

  // ── 3. React.lazy + Suspense：等待/成功/失败 ──
  const LazyPanel = lazy(async () => {
    await sleep(40)
    return {
      default: function Panel(): ReactElement {
        return h('p', { id: 'lazy-content' }, '懒加载面板已就绪')
      },
    }
  })

  const lazyRoot = createRoot(container('lazy-root'))
  await act(async () => {
    lazyRoot.render(h(Suspense, { fallback: h('p', { id: 'suspense-fallback' }, '加载中…') }, h(LazyPanel)))
  })
  const fallbackAtMount = document.getElementById('suspense-fallback') !== null
  const contentAtMount = document.getElementById('lazy-content') !== null
  await act(async () => { await sleep(70) })
  const fallbackAfter = document.getElementById('suspense-fallback') !== null
  const contentAfter = byId('lazy-content').textContent

  console.log('\n== Suspense + React.lazy：加载成功 ==')
  console.log(`挂载瞬间: fallback=${fallbackAtMount}, 内容=${contentAtMount}`)
  console.log(`70ms 后: fallback=${fallbackAfter}, 内容="${contentAfter}"`)
  await act(async () => lazyRoot.unmount())

  const FailingPanel = lazy(async () => {
    await sleep(30)
    throw new Error('chunk 下载失败')
  })
  const failRoot = createRoot(container('fail-root'))
  const originalError2 = console.error
  const failErrors: string[] = []
  console.error = (...args: unknown[]) => { failErrors.push(args.map(String).join(' ').slice(0, 100)) }
  await act(async () => {
    failRoot.render(h(ErrorBoundary, null,
      h(Suspense, { fallback: h('p', { id: 'lazy-fail-fallback' }, '加载中…') },
        h(FailingPanel))))
  })
  const lazyFailFallbackAtMount = document.getElementById('lazy-fail-fallback') !== null
  await act(async () => { await sleep(60) })
  const lazyFailBoundary = document.getElementById('boundary-fallback')?.textContent ?? '(none)'
  console.error = originalError2
  console.log('\n== Suspense + React.lazy：加载失败 ==')
  console.log(`挂载瞬间 fallback=${lazyFailFallbackAtMount}`)
  console.log(`60ms 后由 ErrorBoundary 接住: "${lazyFailBoundary}"`)
  console.log(`期间 console.error: ${failErrors.length} 条`)
  await act(async () => failRoot.unmount())
  await act(async () => stateRoot.unmount())
}

await main()
