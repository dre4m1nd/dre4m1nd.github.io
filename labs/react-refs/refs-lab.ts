// React 19.3.1 + jsdom（TypeScript strict）：useRef 的聚焦、滚动、定时器、上一次值与初始化实验
// 运行：node refs-lab.ts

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

// 先建好 jsdom 全局，再加载 React DOM
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act, useEffect, useRef, useState } = React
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

async function main(): Promise<void> {
  // ── 1. 拿 DOM：聚焦输入框 ──
  let focusRenders = 0

  function SearchBox(): ReactElement {
    focusRenders += 1
    const inputRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
      inputRef.current?.focus()
    }, [])

    return h('div', null,
      h('input', { id: 'search-input', ref: inputRef, placeholder: '搜索' }),
      h('button', {
        id: 'focus-btn',
        onClick: () => inputRef.current?.focus(),
      }, '重新聚焦'))
  }

  const focusRoot = createRoot(container('focus-root'))
  await render(focusRoot, h(SearchBox))
  const activeAfterMount = document.activeElement === byId('search-input')
  const rendersBefore = focusRenders
  // 先让输入框失焦，再点按钮通过 ref 聚焦
  byId('search-input').blur()
  const activeAfterBlur = document.activeElement === byId('search-input')
  await act(async () => click('focus-btn'))

  console.log('== 用途一：聚焦输入框 ==')
  console.log(`挂载后自动聚焦: ${activeAfterMount}（useEffect 里 inputRef.current.focus()）`)
  console.log(`手动失焦后: ${activeAfterBlur}，点击按钮后: ${document.activeElement === byId('search-input')}`)
  console.log(`组件渲染次数: ${rendersBefore} -> ${focusRenders}（聚焦不触发重渲染）`)
  await act(async () => focusRoot.unmount())

  // ── 2. 拿 DOM：滚动到最后一条消息 ──
  let msgRenders = 0
  const scrollCalls: ScrollIntoViewOptions[] = []
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: ScrollIntoViewOptions) => void
  }
  proto.scrollIntoView = (options?: ScrollIntoViewOptions): void => {
    scrollCalls.push(options ?? {})
  }

  function MessageList(): ReactElement {
    msgRenders += 1
    const [messages, setMessages] = useState<string[]>(['第一条'])
    const bottomRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }, [messages.length])

    return h('div', null,
      h('ul', { id: 'messages' }, messages.map((m, index) => h('li', { key: index }, m))),
      h('div', { id: 'messages-bottom', ref: bottomRef }),
      h('button', {
        id: 'add-msg',
        onClick: () => setMessages((prev) => [...prev, `第${prev.length + 1}条`]),
      }, '加一条'))
  }

  const msgRoot = createRoot(container('msg-root'))
  await render(msgRoot, h(MessageList))
  const callsAfterMount = scrollCalls.length
  await act(async () => click('add-msg'))
  await act(async () => click('add-msg'))

  console.log('\n== 用途二：滚动到底部 ==')
  console.log(`消息条数: ${byId('messages').children.length}, 组件渲染次数: ${msgRenders}`)
  console.log(`scrollIntoView 调用: 挂载后 ${callsAfterMount} 次，加两条后共 ${scrollCalls.length} 次`)
  console.log(`最后一次参数: ${JSON.stringify(scrollCalls.at(-1))}`)
  await act(async () => msgRoot.unmount())

  // ── 3. 存定时器：useRef vs useState 的渲染差异 ──
  let refTimerRenders = 0
  let refTimerDone = 0

  function RefTimer({ onDone }: { onDone: () => void }): ReactElement {
    refTimerRenders += 1
    const timerRef = useRef<NodeJS.Timeout | null>(null)
    const [status, setStatus] = useState('idle')

    const start = (): void => {
      clearTimeout(timerRef.current ?? undefined)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setStatus('done')
        onDone()
      }, 50)
    }

    useEffect(() => () => {
      clearTimeout(timerRef.current ?? undefined)
    }, [])

    return h('div', null,
      h('span', { id: 'ref-timer-status' }, status),
      h('button', { id: 'ref-timer-start', onClick: start }, '开始 50ms 定时器'))
  }

  const refTimerRoot = createRoot(container('ref-timer-root'))
  await render(refTimerRoot, h(RefTimer, { onDone: () => { refTimerDone += 1 } }))
  const refBeforeStart = refTimerRenders
  await act(async () => click('ref-timer-start'))
  const refRightAfterClick = refTimerRenders
  await act(async () => { await sleep(70) })
  const refAfterDone = refTimerRenders

  let stateTimerRenders = 0

  function StateTimer(): ReactElement {
    stateTimerRenders += 1
    const [timerId, setTimerId] = useState<NodeJS.Timeout | null>(null)
    const [status, setStatus] = useState('idle')

    const start = (): void => {
      const id = setTimeout(() => {
        setTimerId(null)
        setStatus('done')
      }, 50)
      setTimerId(id)
    }

    return h('div', null,
      h('span', { id: 'state-timer-status' }, status),
      h('span', { id: 'state-timer-id' }, timerId === null ? 'null' : 'set'),
      h('button', { id: 'state-timer-start', onClick: start }, '开始 50ms 定时器'))
  }

  const stateTimerRoot = createRoot(container('state-timer-root'))
  await render(stateTimerRoot, h(StateTimer))
  const stateBeforeStart = stateTimerRenders
  await act(async () => click('state-timer-start'))
  const stateRightAfterClick = stateTimerRenders
  await act(async () => { await sleep(70) })
  const stateAfterDone = stateTimerRenders

  console.log('\n== 用途三：存定时器 ==')
  console.log(`useRef 版渲染次数: 初始 ${refBeforeStart} -> 点击后 ${refRightAfterClick} -> 定时到期 ${refAfterDone}`)
  console.log(`useRef 版到期回调触发: ${refTimerDone} 次，状态=${byId('ref-timer-status').textContent}`)
  console.log(`useState 版渲染次数: 初始 ${stateBeforeStart} -> 点击后 ${stateRightAfterClick} -> 定时到期 ${stateAfterDone}`)
  console.log(`useState 版状态=${byId('state-timer-status').textContent}`)
  await act(async () => refTimerRoot.unmount())
  await act(async () => stateTimerRoot.unmount())

  // 卸载清理：start 后立刻卸载，定时器不应再触发
  let cleanedDone = 0
  const cleanRoot = createRoot(container('clean-root'))
  await render(cleanRoot, h(RefTimer, { onDone: () => { cleanedDone += 1 } }))
  await act(async () => click('ref-timer-start'))
  await act(async () => cleanRoot.unmount())
  await act(async () => { await sleep(80) })
  console.log(`清理验证：卸载后等待 80ms，到期回调触发 ${cleanedDone} 次（应为 0）`)

  // ── 4. 存「上一次的值」：useRef + useEffect ──
  function usePrevious<T>(value: T): T | undefined {
    const ref = useRef<T | undefined>(undefined)
    useEffect(() => {
      ref.current = value
    })
    return ref.current
  }

  let prevRenders = 0
  function PrevDemo(): ReactElement {
    prevRenders += 1
    const [value, setValue] = useState('A')
    const previous = usePrevious(value)
    return h('div', null,
      h('span', { id: 'prev-value' }, `${previous ?? '(空)'} -> ${value}`),
      h('button', { id: 'next-value', onClick: () => setValue((v) => (v === 'A' ? 'B' : 'C')) }, '改值'))
  }

  const prevRoot = createRoot(container('prev-root'))
  await render(prevRoot, h(PrevDemo))
  const prevInitial = byId('prev-value').textContent
  await act(async () => click('next-value'))
  const prevAfter1 = byId('prev-value').textContent
  await act(async () => click('next-value'))
  const prevAfter2 = byId('prev-value').textContent

  console.log('\n== 扩展：存上一次的值 ==')
  console.log(`初始: ${prevInitial}；改一次: ${prevAfter1}；再改一次: ${prevAfter2}；渲染 ${prevRenders} 次`)
  await act(async () => prevRoot.unmount())

  // ── 5. 坑：useRef(expensive()) 的参数每次渲染都会求值 ──
  let initCalls = 0
  let initRenders = 0
  function ExpensiveInit(): ReactElement {
    initRenders += 1
    const [n, setN] = useState(0)
    const ref = useRef(++initCalls)
    return h('div', null,
      h('span', { id: 'init-value' }, `ref=${String(ref.current)}`),
      h('button', { id: 'init-bump', onClick: () => setN((x) => x + 1) }, `state=${n}`))
  }

  const initRoot = createRoot(container('init-root'))
  await render(initRoot, h(ExpensiveInit))
  await act(async () => click('init-bump'))
  await act(async () => click('init-bump'))
  console.log('\n== 坑：useRef 初始化表达式每次渲染都执行 ==')
  console.log(`useRef(++initCalls)：渲染 ${initRenders} 次，初始化表达式执行 ${initCalls} 次，${byId('init-value').textContent}`)
  await act(async () => initRoot.unmount())
}

await main()
