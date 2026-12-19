// React 19.3.1 + jsdom（TypeScript strict）：Context 换主题、props 钻取与重渲染实验
// 运行：node context-lab.ts

import { JSDOM } from 'jsdom'
import type { ReactElement, ReactNode } from 'react'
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
const { act, useCallback, useContext, useMemo, useState } = React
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

type Theme = 'light' | 'dark'

interface ThemeValue {
  theme: Theme
  toggle: () => void
}

function nextTheme(theme: Theme): Theme {
  return theme === 'light' ? 'dark' : 'light'
}

async function main(): Promise<void> {
  // ── 1. Props 钻取：改一次主题，整条链路都重新渲染 ──
  const drillRenders = { root: 0, layout: 0, sidebar: 0, toolbar: 0, button: 0 }

  function DrillButton({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
    drillRenders.button += 1
    return h('button', { id: 'drill-toggle', onClick: onToggle }, `主题：${theme}`)
  }

  function DrillToolbar({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
    drillRenders.toolbar += 1
    return h('div', null, h(DrillButton, { theme, onToggle }))
  }

  function DrillSidebar({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
    drillRenders.sidebar += 1
    return h('aside', null, h(DrillToolbar, { theme, onToggle }))
  }

  function DrillLayout({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
    drillRenders.layout += 1
    return h('main', null, h(DrillSidebar, { theme, onToggle }))
  }

  function DrillRoot() {
    drillRenders.root += 1
    const [theme, setTheme] = useState<Theme>('light')
    const onToggle = useCallback(() => setTheme(nextTheme), [])
    return h('div', null,
      h('span', { id: 'drill-state' }, theme),
      h(DrillLayout, { theme, onToggle }))
  }

  const drillRoot = createRoot(container('drill-root'))
  await render(drillRoot, h(DrillRoot))
  await act(async () => click('drill-toggle'))
  await act(async () => click('drill-toggle'))

  console.log('== Props 钻取（点击切换两次）==')
  console.log(`初始展示: ${byId('drill-state').textContent}, 按钮: ${byId('drill-toggle').textContent}`)
  console.log(`渲染次数: ${JSON.stringify(drillRenders)}`)
  const drillTotal = Object.values(drillRenders).reduce((a, b) => a + b, 0)
  console.log(`5 个组件合计渲染: ${drillTotal} 次（初始 5 次 + 每次切换 5 次 × 2）`)
  await act(async () => drillRoot.unmount())

  // ── 2. Context：只让消费组件重渲染，中间层不动 ──
  const ThemeCtx = React.createContext<ThemeValue>({ theme: 'light', toggle: () => {} })
  const ctxRenders = { provider: 0, layout: 0, toolbar: 0, themeButton: 0, label: 0, staticText: 0 }

  const StaticText = (): ReactElement => {
    ctxRenders.staticText += 1
    return h('span', { id: 'ctx-static' }, '不读 Context 的静态说明')
  }

  const CtxLabel = (): ReactElement => {
    ctxRenders.label += 1
    const { theme } = useContext(ThemeCtx)
    return h('span', { id: 'ctx-label' }, theme)
  }

  const CtxButton = (): ReactElement => {
    ctxRenders.themeButton += 1
    const { theme, toggle } = useContext(ThemeCtx)
    return h('button', { id: 'ctx-toggle', onClick: toggle }, `主题：${theme}`)
  }

  function CtxToolbar(): ReactElement {
    ctxRenders.toolbar += 1
    return h('div', null, h(CtxButton), h(CtxLabel), h(StaticText))
  }

  function CtxLayout(): ReactElement {
    ctxRenders.layout += 1
    return h('section', null, h(CtxToolbar))
  }

  function CtxProvider({ children }: { children: ReactNode }): ReactElement {
    ctxRenders.provider += 1
    const [theme, setTheme] = useState<Theme>('light')
    const toggle = useCallback(() => setTheme(nextTheme), [])
    const value = useMemo<ThemeValue>(() => ({ theme, toggle }), [theme, toggle])
    return h(ThemeCtx.Provider, { value }, children)
  }

  const ctxRoot = createRoot(container('ctx-root'))
  await render(ctxRoot, h(CtxProvider, null, h(CtxLayout)))
  await act(async () => click('ctx-toggle'))
  await act(async () => click('ctx-toggle'))

  console.log('\n== Context（useMemo 稳定 value，点击切换两次）==')
  console.log(`当前主题: ${byId('ctx-label').textContent}, 按钮: ${byId('ctx-toggle').textContent}`)
  console.log(`渲染次数: ${JSON.stringify(ctxRenders)}`)

  // ── 3. Provider 内联对象 vs useMemo：无关状态更新时 ──
  interface BoxValue {
    theme: Theme
    toggle: () => void
  }
  const BoxCtx = React.createContext<BoxValue>({ theme: 'light', toggle: () => {} })

  function makeBoxApp(memoize: boolean): {
    App: () => ReactElement
    getCount: () => number
  } {
    let consumerRenders = 0
    function BoxConsumer(): ReactElement {
      consumerRenders += 1
      const { theme } = useContext(BoxCtx)
      return h('span', { id: `box-theme-${memoize ? 'memo' : 'inline'}` }, theme)
    }
    // 关键：children 只创建一次，Provider 自己更新状态时这个元素引用不变
    const stableChild = h(BoxConsumer)
    function BoxApp(): ReactElement {
      const [theme, setTheme] = useState<Theme>('light')
      const [tick, setTick] = useState(0)
      const toggle = useCallback(() => setTheme(nextTheme), [])
      const value = useMemo<BoxValue>(() => ({ theme, toggle }), [theme, toggle])
      return h('div', null,
        h('span', { id: `box-tick-${memoize ? 'memo' : 'inline'}` }, String(tick)),
        h('button', {
          id: `box-bump-${memoize ? 'memo' : 'inline'}`,
          onClick: () => setTick((n) => n + 1),
        }, 'bump'),
        h(BoxCtx.Provider, { value: memoize ? value : { theme, toggle } }, stableChild))
    }
    return { App: BoxApp, getCount: () => consumerRenders }
  }

  const inlineApp = makeBoxApp(false)
  const inlineRoot = createRoot(container('inline-root'))
  await render(inlineRoot, h(inlineApp.App))
  const inlineBefore = inlineApp.getCount()
  await act(async () => click('box-bump-inline'))
  await act(async () => click('box-bump-inline'))
  const inlineAfter = inlineApp.getCount()

  const memoApp = makeBoxApp(true)
  const memoRoot = createRoot(container('memo-root'))
  await render(memoRoot, h(memoApp.App))
  const memoBefore = memoApp.getCount()
  await act(async () => click('box-bump-memo'))
  await act(async () => click('box-bump-memo'))
  const memoAfter = memoApp.getCount()

  console.log('\n== Provider 内联 value vs useMemo（只改无关状态 tick 两次）==')
  console.log(`内联对象：消费者渲染 ${inlineBefore} -> ${inlineAfter} 次（+${inlineAfter - inlineBefore}）`)
  console.log(`useMemo：消费者渲染 ${memoBefore} -> ${memoAfter} 次（+${memoAfter - memoBefore}）`)
  await act(async () => inlineRoot.unmount())
  await act(async () => memoRoot.unmount())

  // ── 4. 切主题不会重置子树组件自己的 state ──
  function CounterPanel(): ReactElement {
    const [count, setCount] = useState(0)
    return h('div', null,
      h('span', { id: 'panel-count' }, String(count)),
      h('button', { id: 'panel-inc', onClick: () => setCount((n) => n + 1) }, '+1'))
  }

  function KeepApp(): ReactElement {
    const [theme, setTheme] = useState<Theme>('light')
    const value = useMemo<ThemeValue>(() => ({ theme, toggle: () => setTheme(nextTheme) }), [theme])
    return h(ThemeCtx.Provider, { value },
      h('span', { id: 'keep-theme' }, theme),
      h('button', { id: 'keep-toggle', onClick: value.toggle }, 'toggle'),
      h(CounterPanel))
  }

  const keepRoot = createRoot(container('keep-root'))
  await render(keepRoot, h(KeepApp))
  await act(async () => click('panel-inc'))
  await act(async () => click('panel-inc'))
  const keepCountBefore = byId('panel-count').textContent
  await act(async () => click('keep-toggle'))
  const keepCountAfter = byId('panel-count').textContent
  const keepTheme = byId('keep-theme').textContent
  console.log('\n== 主题切换是否重置子组件 state ==')
  console.log(`切换前计数=${keepCountBefore}，点击主题按钮后主题=${keepTheme}，计数=${keepCountAfter}`)
  await act(async () => keepRoot.unmount())

  // ── 5. 默认值与「必须在 Provider 内使用」的守卫 ──
  const DefaultCtx = React.createContext('light')
  function DefaultReader(): ReactElement {
    const theme = useContext(DefaultCtx)
    return h('span', { id: 'default-ctx' }, theme)
  }
  const StrictCtx = React.createContext<Theme | undefined>(undefined)
  function useStrictTheme(): Theme {
    const value = useContext(StrictCtx)
    if (value === undefined) {
      throw new Error('useTheme 必须在 ThemeProvider 内使用')
    }
    return value
  }
  class CatchError extends React.Component<{ children: ReactNode }, { message: string | null }> {
    state: { message: string | null } = { message: null }
    static getDerivedStateFromError(error: unknown): { message: string } {
      return { message: error instanceof Error ? error.message : String(error) }
    }
    render(): ReactNode {
      if (this.state.message) return h('span', { id: 'strict-error' }, this.state.message)
      return this.props.children
    }
  }
  function StrictBad(): ReactElement {
    const theme = useStrictTheme()
    return h('span', null, theme)
  }

  const defaultRoot = createRoot(container('default-root'))
  const originalError = console.error
  const errors: string[] = []
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ').slice(0, 80)) }
  await render(defaultRoot, h('div', null,
    h(DefaultReader),
    h(CatchError, null, h(StrictBad))))
  console.error = originalError

  console.log('\n== 默认 Context 与守卫 Hook ==')
  console.log(`Provider 外读默认值: ${byId('default-ctx').textContent}`)
  console.log(`Provider 外读 StrictCtx: ${byId('strict-error').textContent}`)
  console.log(`console.error 次数: ${errors.length}`)
  await act(async () => defaultRoot.unmount())
}

await main()
