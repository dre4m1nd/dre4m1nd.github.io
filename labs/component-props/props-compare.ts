// React 19 + Vue 3.5 + jsdom（TypeScript strict）：组件封装、props、slots/emits 对照
// 运行：node props-compare.ts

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
  HTMLInputElement: dom.window.HTMLInputElement,
  SVGElement: dom.window.SVGElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  Text: dom.window.Text,
  Comment: dom.window.Comment,
  DocumentFragment: dom.window.DocumentFragment,
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
}
;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// 先建好 jsdom 全局，再加载 React DOM / Vue
const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = React
const { jsx } = await import('react/jsx-runtime')
const h = React.createElement
const { createApp, defineComponent, h: vh, ref, nextTick } = await import('vue')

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

function inputById(id: string): HTMLInputElement {
  const node = document.getElementById(id)
  if (!(node instanceof dom.window.HTMLInputElement)) throw new Error(`input #${id} not found`)
  return node
}

async function reactRender(root: Root, element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element)
  })
}

function setInput(el: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')
  if (!descriptor?.set) throw new Error('HTMLInputElement.value setter not found')
  descriptor.set.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

// 1. 默认值：ES 默认参数只对 undefined 生效
function Greeting({ name = 'World' }: { name?: string | null }) {
  return h('span', null, String(name))
}

// React 19 已移除函数组件的 defaultProps
function Legacy({ name }: { name?: string }) {
  return h('span', null, String(name))
}
Object.assign(Legacy, { defaultProps: { name: 'LegacyDefault' } })

// props 是否被冻结？函数组件内部能不能改？
function ReadOnlyProps(props: { name: string }) {
  const frozen = Object.isFrozen(props)
  let mutation = 'allowed'
  try {
    props.name = 'changed-in-child'
  } catch (error) {
    mutation = error instanceof Error ? error.constructor.name : String(error)
  }
  return h('span', null, `${frozen}|${mutation}|${props.name}`)
}

// 2. 受控 / 非受控
function Controlled({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return h('input', {
    id: 'controlled',
    value,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.value),
  })
}

function ControlledParent() {
  const [value, setValue] = React.useState('A')
  return h('div', null,
    h(Controlled, { value, onChange: setValue }),
    h('span', { id: 'controlled-state' }, value))
}

function Uncontrolled({ initial }: { initial: string }) {
  return h('input', { id: 'uncontrolled', defaultValue: initial })
}

function UncontrolledParent() {
  const [initial, setInitial] = React.useState('A')
  return h('div', null,
    h(Uncontrolled, { initial }),
    h('span', { id: 'uncontrolled-prop' }, initial),
    h('button', {
      id: 'change-initial',
      onClick: () => setInitial('B'),
    }, 'change'))
}

// 3. React.memo：浅比较 props 的身份
let plainRenders = 0
let memoRenders = 0
let objectMemoRenders = 0

function Plain({ label }: { label: string }) {
  plainRenders += 1
  return h('span', null, label)
}

const Memo = React.memo(function Memo({ label }: { label: string }) {
  memoRenders += 1
  return h('span', null, label)
})

const ObjectMemo = React.memo(function ObjectMemo({ config }: { config: { value: string } }) {
  objectMemoRenders += 1
  return h('span', null, config.value)
})

function MemoParent() {
  const [n, setN] = React.useState(0)
  return h('div', null,
    h('button', { id: 'bump', onClick: () => setN((x) => x + 1) }, `n=${n}`),
    h(Plain, { label: 'x' }),
    h(Memo, { label: 'x' }),
    h(ObjectMemo, { config: { value: 'x' } }))
}

// 4. children：默认插槽 + Children API + memo 身份
interface SlotDemoProps {
  header: ReactNode
  footer: ReactNode
  children?: ReactNode
}

function SlotDemo({ header, footer, children }: SlotDemoProps) {
  return h('section', null,
    header,
    h('span', { id: 'children-count' }, String(React.Children.count(children))),
    h('span', { id: 'children-array' }, String(React.Children.toArray(children).length)),
    h('div', { id: 'children-body' },
      React.Children.map(children, (child, index) =>
        h('span', { key: index }, child))),
    footer)
}

let onlyError = false
try {
  React.Children.only([h('i'), h('i')])
} catch {
  onlyError = true
}

let wrapperRenders = 0
const MemoWrapper = React.memo(function MemoWrapper({ children }: { children?: ReactNode }) {
  wrapperRenders += 1
  return h('div', { id: 'wrapper' }, children)
})

function ChildrenParent() {
  const [n, setN] = React.useState(0)
  return h('div', null,
    h('button', { id: 'bump-children', onClick: () => setN((x) => x + 1) }, `n=${n}`),
    h(MemoWrapper, null, h('span', { id: 'child-content' }, 'child')))
}

async function main(): Promise<void> {
  // ── React props 默认值与只读 ──
  const greetingRoot = createRoot(container('greeting'))
  await act(async () => {
    greetingRoot.render(h(React.Fragment, null,
      h('span', { id: 'g-undefined' }, h(Greeting)),
      h('span', { id: 'g-null' }, h(Greeting, { name: null })),
      h('span', { id: 'g-empty' }, h(Greeting, { name: '' }))))
  })
  console.log('== React props 默认值与只读 ==')
  console.log(`未传 name -> ${JSON.stringify(byId('g-undefined').textContent)}`)
  console.log(`name=null -> ${JSON.stringify(byId('g-null').textContent)}`)
  console.log(`name="" -> ${JSON.stringify(byId('g-empty').textContent)}`)

  const legacyRoot = createRoot(container('legacy'))
  const warnings: string[] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => warnings.push(args.map(String).join(' '))
  await act(async () => {
    // 用 JSX runtime 渲染，模拟真实 JSX 编译结果
    legacyRoot.render(jsx(Legacy, {}))
  })
  console.error = originalError
  console.log(`函数组件 defaultProps（JSX） -> ${JSON.stringify(byId('legacy').textContent)}`)
  console.log(`defaultProps 警告: ${warnings.length > 0}`)

  const readOnlyRoot = createRoot(container('readonly'))
  await act(async () => {
    readOnlyRoot.render(h(ReadOnlyProps, { name: 'Ada' }))
  })
  console.log(`props 冻结/改写结果 -> ${byId('readonly').textContent}`)
  await act(async () => {
    greetingRoot.unmount()
    legacyRoot.unmount()
    readOnlyRoot.unmount()
  })

  // ── 受控 / 非受控 ──
  const controlledRoot = createRoot(container('controlled-root'))
  await reactRender(controlledRoot, h(ControlledParent))
  await act(async () => {
    setInput(inputById('controlled'), 'B')
  })
  console.log('\n== 受控 vs 非受控 ==')
  console.log(`controlled input=${inputById('controlled').value}, state=${byId('controlled-state').textContent}`)

  const uncontrolledRoot = createRoot(container('uncontrolled-root'))
  await reactRender(uncontrolledRoot, h(UncontrolledParent))
  const uncontrolledInput = inputById('uncontrolled')
  const valueBefore = uncontrolledInput.value
  await act(async () => {
    byId('change-initial').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  console.log(`uncontrolled input(改 prop 前)=${valueBefore}, input(改 prop 后)=${uncontrolledInput.value}, prop=${byId('uncontrolled-prop').textContent}`)
  await act(async () => {
    controlledRoot.unmount()
    uncontrolledRoot.unmount()
  })

  // ── React.memo ──
  const memoRoot = createRoot(container('memo-root'))
  await reactRender(memoRoot, h(MemoParent))
  await act(async () => {
    byId('bump').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  console.log('\n== React.memo 与 props 身份 ==')
  console.log(`plain 渲染次数: ${plainRenders}`)
  console.log(`memo 渲染次数: ${memoRenders}`)
  console.log(`memo + 内联对象 props 渲染次数: ${objectMemoRenders}`)
  await act(async () => memoRoot.unmount())

  // ── children：默认插槽、Children API、memo 身份 ──
  const slotsRoot = createRoot(container('slots-root'))
  await reactRender(slotsRoot, h(SlotDemo, {
    header: h('h3', { id: 'slot-header' }, 'Header'),
    footer: h('footer', { id: 'slot-footer' }, 'Footer'),
  }, h('span', { id: 'slot-a' }, 'A'), h('span', { id: 'slot-b' }, 'B'), 'text'))

  console.log('\n== children 与 Children API ==')
  console.log(`children count: ${byId('children-count').textContent}`)
  console.log(`toArray length: ${byId('children-array').textContent}`)
  console.log(`具名 header/footer: ${byId('slot-header').textContent}/${byId('slot-footer').textContent}`)
  console.log(`Children.only(两个元素) 抛错: ${onlyError}`)

  const childrenRoot = createRoot(container('children-root'))
  await reactRender(childrenRoot, h(ChildrenParent))
  await act(async () => {
    byId('bump-children').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  console.log(`memo wrapper 带 children 的渲染次数: ${wrapperRenders}`)
  await act(async () => {
    slotsRoot.unmount()
    childrenRoot.unmount()
  })

  // ── Vue 3：defaults / slots / emits / attrs / v-model ──
  const VueModal = defineComponent({
    props: {
      title: { type: String, required: true },
      open: { type: Boolean, default: true },
      size: { type: String, default: 'md' },
    },
    emits: ['close'],
    setup(props, { slots, emit }) {
      return () => props.open
        ? vh('div', { class: ['modal', `modal--${props.size}`] }, [
          vh('h2', null, props.title),
          slots.default?.(),
          vh('footer', null, slots.footer?.()),
          vh('button', {
            id: 'vue-close',
            onClick: () => emit('close'),
          }, 'close'),
        ])
        : null
    },
  })

  let vueClosed = 0
  const VueParent = defineComponent({
    setup() {
      return () => vh(VueModal, {
        title: 'Hello',
        class: 'from-parent',
        onClose: () => { vueClosed += 1 },
      }, {
        default: () => vh('p', { id: 'vue-body' }, 'body'),
        footer: () => vh('span', { id: 'vue-footer' }, 'footer'),
      })
    },
  })

  const vueHost = container('vue-host')
  const vueApp = createApp(VueParent)
  vueApp.mount(vueHost)
  await nextTick()

  const vueRoot = vueHost.querySelector('.modal')
  console.log('\n== Vue 3 props / slots / emits / attrs ==')
  console.log(`默认 size class: ${vueRoot?.className}`)
  console.log(`默认插槽: ${byId('vue-body').textContent}`)
  console.log(`具名插槽: ${byId('vue-footer').textContent}`)

  byId('vue-close').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await nextTick()
  console.log(`emit close 次数: ${vueClosed}`)
  vueApp.unmount()

  // ── Vue 的 v-model 合同：modelValue + update:modelValue ──
  const VueModelInput = defineComponent({
    props: { modelValue: { type: String, default: '' } },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      return () => vh('input', {
        id: 'vue-model',
        value: props.modelValue,
        onInput: (event: Event) => {
          const target = event.target
          if (target instanceof dom.window.HTMLInputElement) emit('update:modelValue', target.value)
        },
      })
    },
  })

  const VueModelParent = defineComponent({
    setup() {
      const value = ref('A')
      return () => vh('div', null, [
        vh(VueModelInput, {
          modelValue: value.value,
          'onUpdate:modelValue': (next: string) => { value.value = next },
        }),
        vh('span', { id: 'vue-model-state' }, value.value),
      ])
    },
  })

  const vueModelHost = container('vue-model-host')
  const vueModelApp = createApp(VueModelParent)
  vueModelApp.mount(vueModelHost)
  await nextTick()
  setInput(inputById('vue-model'), 'B')
  await nextTick()
  console.log(`v-model 合同: input=${inputById('vue-model').value}, state=${byId('vue-model-state').textContent}`)
  vueModelApp.unmount()
}

await main()
