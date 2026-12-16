// React 19 + jsdom（TypeScript strict）: 常用 Hook 与自定义 Hook 的行为实验
// 运行：node hooks-lab.ts

import { JSDOM } from 'jsdom'
import type { ChangeEvent, Dispatch, ReactElement, SetStateAction } from 'react'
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
  HTMLInputElement: dom.window.HTMLInputElement,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// 先建好 jsdom 全局，再加载 React DOM：React DOM 在模块初始化时读取 window/document
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const {
  act, useCallback, useContext, useEffect, useId, useLayoutEffect,
  useMemo, useRef, useState, createContext,
} = React
const h = React.createElement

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

function text(id: string): string {
  const node = document.getElementById(id)
  if (!node) throw new Error(`#${id} not found`)
  return node.textContent ?? ''
}

async function render(root: Root, element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element)
  })
}

async function click(id: string): Promise<void> {
  const node = document.getElementById(id)
  if (!node) throw new Error(`#${id} not found`)
  await act(async () => {
    node.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}

function setInput(el: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    'value',
  )
  if (!descriptor?.set) throw new Error('HTMLInputElement.value setter not found')
  descriptor.set.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

async function main(): Promise<void> {
  // ── 1. effect 顺序与清理 ──
  const effectLog: string[] = []

  function Child({ id }: { id: number }) {
    useEffect(() => {
      effectLog.push(`child${id}:mount`)
      return () => {
        effectLog.push(`child${id}:cleanup`)
      }
    }, [])
    return h('i', null, id)
  }

  function EffectParent() {
    useEffect(() => {
      effectLog.push('parent:mount')
      return () => {
        effectLog.push('parent:cleanup')
      }
    }, [])
    return h(React.Fragment, null,
      h(Child, { id: 1 }),
      h(Child, { id: 2 }))
  }

  const effectRoot = createRoot(container('effect-root'))
  await render(effectRoot, h(EffectParent))
  console.log('== effect 顺序与清理 ==')
  console.log(`mount: ${effectLog.join(' -> ')}`)
  effectLog.length = 0
  await act(async () => effectRoot.unmount())
  console.log(`unmount: ${effectLog.join(' -> ')}`)

  // ── 2. 依赖数组：对象每次渲染都是新引用 ──
  let objectRuns = 0
  let stableRuns = 0

  function ObjectDeps() {
    const [n, setN] = useState(0)
    const options = { page: 1 }
    useEffect(() => {
      objectRuns += 1
    }, [options])
    return h('button', { id: 'object-bump', onClick: () => setN((v) => v + 1) }, `n=${n}`)
  }

  function StableDeps() {
    const [n, setN] = useState(0)
    const options = useMemo(() => ({ page: 1 }), [])
    useEffect(() => {
      stableRuns += 1
    }, [options])
    return h('button', { id: 'stable-bump', onClick: () => setN((v) => v + 1) }, `n=${n}`)
  }

  const objectRoot = createRoot(container('object-root'))
  await render(objectRoot, h(React.Fragment, null,
    h(ObjectDeps), h(StableDeps)))
  await click('object-bump')
  await click('object-bump')
  await click('stable-bump')
  await click('stable-bump')
  console.log('\n== 依赖数组 ==')
  console.log(`内联对象 options 的 effect 次数: ${objectRuns}`)
  console.log(`useMemo 稳定 options 的 effect 次数: ${stableRuns}`)
  await act(async () => objectRoot.unmount())

  // ── 3. 闭包：effect 捕获的是那次渲染的值 ──
  let staleTick: (() => void) | undefined
  let functionalTick: (() => void) | undefined

  function StaleClosure() {
    const [count, setCount] = useState(0)
    useEffect(() => {
      staleTick = () => setCount(count + 1)
    }, [])
    useEffect(() => {
      functionalTick = () => setCount((c) => c + 1)
    }, [])
    return h('span', { id: 'stale-count' }, String(count))
  }

  const staleRoot = createRoot(container('stale-root'))
  await render(staleRoot, h(StaleClosure))
  await act(async () => {
    if (!staleTick) throw new Error('staleTick not assigned')
    staleTick()
    staleTick()
  })
  console.log('\n== 闭包 ==')
  console.log(`staleTick × 2 -> ${text('stale-count')}`)
  await act(async () => {
    if (!functionalTick) throw new Error('functionalTick not assigned')
    functionalTick()
    functionalTick()
  })
  console.log(`再 functionalTick × 2 -> ${text('stale-count')}`)
  await act(async () => staleRoot.unmount())

  // ── 4. useRef：改值不触发渲染 ──
  let refValue = 0

  function RefDemo() {
    const [state, setState] = useState(0)
    const ref = useRef(0)
    const renders = useRef(0)
    renders.current += 1

    return h('div', null,
      h('span', { id: 'ref-renders' }, String(renders.current)),
      h('span', { id: 'ref-state' }, String(state)),
      h('span', { id: 'ref-value' }, String(ref.current)),
      h('button', {
        id: 'ref-bump',
        onClick: () => {
          ref.current += 1
          refValue = ref.current
        },
      }, 'ref++'),
      h('button', { id: 'ref-state-bump', onClick: () => setState((v) => v + 1) }, 'state++'))
  }

  const refRoot = createRoot(container('ref-root'))
  await render(refRoot, h(RefDemo))
  await click('ref-bump')
  await click('ref-bump')
  console.log('\n== useRef ==')
  console.log(`ref 改两次后: renders=${text('ref-renders')}, 显示值=${text('ref-value')}, ref.current=${refValue}`)
  await click('ref-state-bump')
  console.log(`再改一次 state: renders=${text('ref-renders')}, 显示值=${text('ref-value')}`)
  await act(async () => refRoot.unmount())

  // ── 5. useContext：value 对象身份导致消费者重渲染 ──
  const ThemeContext = createContext({ n: 0 })
  let plainCtxRenders = 0
  let memoCtxRenders = 0

  function PlainConsumer() {
    plainCtxRenders += 1
    const value = useContext(ThemeContext)
    return h('span', null, value.n)
  }

  const MemoConsumer = React.memo(function MemoConsumer() {
    memoCtxRenders += 1
    const value = useContext(ThemeContext)
    return h('span', null, value.n)
  })

  function PlainProvider() {
    const [n] = useState(0)
    const [other, setOther] = useState(0)
    return h(ThemeContext.Provider, { value: { n } },
      h('button', { id: 'ctx-plain-bump', onClick: () => setOther((v) => v + 1) }, `other=${other}`),
      h(PlainConsumer))
  }

  function MemoProvider() {
    const [n] = useState(0)
    const [other, setOther] = useState(0)
    const value = useMemo(() => ({ n }), [n])
    return h(ThemeContext.Provider, { value },
      h('button', { id: 'ctx-memo-bump', onClick: () => setOther((v) => v + 1) }, `other=${other}`),
      h(MemoConsumer))
  }

  const ctxPlainRoot = createRoot(container('ctx-plain-root'))
  const ctxMemoRoot = createRoot(container('ctx-memo-root'))
  await render(ctxPlainRoot, h(PlainProvider))
  await render(ctxMemoRoot, h(MemoProvider))
  await click('ctx-plain-bump')
  await click('ctx-memo-bump')
  console.log('\n== useContext ==')
  console.log(`内联 value: consumer 渲染 ${plainCtxRenders} 次`)
  console.log(`useMemo value: consumer 渲染 ${memoCtxRenders} 次`)
  await act(async () => {
    ctxPlainRoot.unmount()
    ctxMemoRoot.unmount()
  })

  // ── 6. useLayoutEffect vs useEffect 顺序 ──
  const layoutOrder: string[] = []
  function LayoutDemo() {
    useLayoutEffect(() => {
      layoutOrder.push('useLayoutEffect')
    }, [])
    useEffect(() => {
      layoutOrder.push('useEffect')
    }, [])
    return h('span', null, 'layout')
  }

  const layoutRoot = createRoot(container('layout-root'))
  await render(layoutRoot, h(LayoutDemo))
  console.log('\n== layout vs passive ==')
  console.log(`执行顺序: ${layoutOrder.join(' -> ')}`)
  await act(async () => layoutRoot.unmount())

  // ── 7. useId：唯一且跨渲染稳定 ──
  function IdDemo() {
    const id = useId()
    const [n, setN] = useState(0)
    return h('div', null,
      h('input', { id, readOnly: true }),
      h('button', { id: 'id-bump', onClick: () => setN((v) => v + 1) }, `n=${n}`))
  }

  const idRoot = createRoot(container('id-root'))
  await render(idRoot, h(React.Fragment, null,
    h(IdDemo), h(IdDemo)))
  const idsBefore = [...document.querySelectorAll('#id-root input')].map((el) => el.id)
  await click('id-bump')
  const idsAfter = [...document.querySelectorAll('#id-root input')].map((el) => el.id)
  console.log('\n== useId ==')
  console.log(`两个 id: ${idsBefore.join(' / ')}`)
  console.log(`唯一: ${new Set(idsBefore).size === idsBefore.length}, 重渲染后稳定: ${idsBefore.join() === idsAfter.join()}`)
  await act(async () => idRoot.unmount())

  // ── 8. 自定义 Hook：useToggle / useDebounce / useLocalStorage ──
  function useToggle(initial = false): [boolean, () => void] {
    const [on, setOn] = useState(initial)
    const toggle = useCallback(() => setOn((v) => !v), [])
    return [on, toggle]
  }

  function useDebounce<T>(value: T, delay: number): T {
    const [debounced, setDebounced] = useState(value)
    useEffect(() => {
      const id = setTimeout(() => setDebounced(value), delay)
      return () => clearTimeout(id)
    }, [value, delay])
    return debounced
  }

  function useLocalStorage<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const [value, setValue] = useState<T>(() => {
      const raw = window.localStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    })
    useEffect(() => {
      window.localStorage.setItem(key, JSON.stringify(value))
    }, [key, value])
    return [value, setValue]
  }

  function CustomDemo() {
    const [on, toggle] = useToggle(false)
    const [text, setText] = useState('A')
    const debounced = useDebounce(text, 40)
    const [stored, setStored] = useLocalStorage('hooks-lab-key', 'A')

    return h('div', null,
      h('button', { id: 'toggle', onClick: toggle }, String(on)),
      h('input', {
        id: 'debounce-input',
        value: text,
        onChange: (e: ChangeEvent<HTMLInputElement>) => setText(e.target.value),
      }),
      h('span', { id: 'debounce-value' }, debounced),
      h('button', { id: 'storage-set', onClick: () => setStored('B') }, 'store B'),
      h('span', { id: 'storage-value' }, stored),
      h('span', { id: 'storage-raw' }, window.localStorage.getItem('hooks-lab-key') || ''))
  }

  window.localStorage.removeItem('hooks-lab-key')
  const customRoot = createRoot(container('custom-root'))
  await render(customRoot, h(CustomDemo))
  await click('toggle')
  const toggleText = text('toggle')

  const debounceInput = document.getElementById('debounce-input')
  if (!(debounceInput instanceof dom.window.HTMLInputElement)) throw new Error('debounce input not found')
  await act(async () => {
    setInput(debounceInput, 'B')
  })
  const debounceImmediate = text('debounce-value')
  await act(async () => {
    await sleep(70)
  })
  const debounceLater = text('debounce-value')

  await click('storage-set')
  const stored = text('storage-value')
  const storedRaw = window.localStorage.getItem('hooks-lab-key')

  console.log('\n== 自定义 Hook ==')
  console.log(`useToggle: ${toggleText}`)
  console.log(`useDebounce: 输入 B 后立即=${debounceImmediate}, 70ms 后=${debounceLater}`)
  console.log(`useLocalStorage: state=${stored}, localStorage=${storedRaw}`)
  await act(async () => customRoot.unmount())
}

await main()
