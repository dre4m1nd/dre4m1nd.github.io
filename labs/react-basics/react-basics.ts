// React 19 + jsdom（TypeScript strict）: useState 快照、函数式更新、对象可变性、派生状态与 className/内联样式
// 运行：node react-basics.ts

import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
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

// 先建好 jsdom 全局，再加载 React DOM：React DOM 在模块初始化时读取 window/document
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = React
const h = React.createElement

function el(id: string): HTMLElement {
  const node = document.getElementById(id)
  if (!node) throw new Error(`#${id} not found`)
  return node
}

function text(id: string): string {
  return el(id).textContent ?? ''
}

async function click(id: string): Promise<void> {
  await act(async () => {
    el(id).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
}

interface CounterProps {
  id: string
  updater: boolean
}

// 1. 直接值 vs 函数式更新：同一次事件里连调三次
function Counter({ id, updater }: CounterProps) {
  const [count, setCount] = React.useState(0)
  const onClick = () => {
    if (updater) {
      setCount((c) => c + 1)
      setCount((c) => c + 1)
      setCount((c) => c + 1)
    } else {
      setCount(count + 1)
      setCount(count + 1)
      setCount(count + 1)
    }
  }
  return h('button', { id, onClick }, String(count))
}

// 2. 对象 state：原地改再 set 同一个引用
function Form() {
  const [form, setForm] = React.useState({ name: 'A' })
  const renders = React.useRef(0)
  renders.current += 1

  return h('div', null,
    h('span', { id: 'name' }, form.name),
    h('span', { id: 'renders' }, String(renders.current)),
    h('button', {
      id: 'mutate',
      onClick: () => {
        form.name = 'B'
        setForm(form)
      },
    }, 'mutate'),
    h('button', {
      id: 'replace',
      onClick: () => setForm({ ...form, name: 'C' }),
    }, 'replace'))
}

// 3. 派生状态 vs 冗余 state
function Name() {
  const [first, setFirst] = React.useState('Ada')
  const [last] = React.useState('Lovelace')
  const [full] = React.useState('Ada Lovelace')

  return h('div', null,
    h('span', { id: 'derived' }, `${first} ${last}`),
    h('span', { id: 'redundant' }, full),
    h('button', { id: 'rename', onClick: () => setFirst('Grace') }, 'rename'))
}

// 4. className 与内联样式最终渲染成什么
function Styled() {
  return h('div', {
    id: 'styled',
    className: 'card active',
    style: { backgroundColor: 'rgb(97, 218, 251)', fontSize: 20, padding: '8px 12px' },
  }, 'hi')
}

async function main(): Promise<void> {
  const root = createRoot(el('root'))

  await act(async () => {
    root.render(h(React.Fragment, null,
      h(Counter, { id: 'direct', updater: false }),
      h(Counter, { id: 'updater', updater: true }),
      h(Form),
      h(Name),
      h(Styled)))
  })

  console.log('== 直接值 vs 函数式更新（一次点击里连调三次）==')
  await click('direct')
  console.log(`setCount(count + 1) × 3 -> ${text('direct')}`)
  await click('updater')
  console.log(`setCount(c => c + 1) × 3 -> ${text('updater')}`)

  console.log('\n== 对象 state：原地修改 vs 新对象 ==')
  await click('mutate')
  console.log(`mutate 同一引用后: name=${text('name')}, renders=${text('renders')}`)
  await click('replace')
  console.log(`replace 新对象后: name=${text('name')}, renders=${text('renders')}`)

  console.log('\n== 派生状态 vs 冗余 state ==')
  await click('rename')
  console.log(`first 改成 Grace 后: derived="${text('derived')}", redundant="${text('redundant')}"`)

  console.log('\n== className 与内联样式 ==')
  console.log(el('styled').outerHTML)

  await act(async () => root.unmount())
}

await main()
