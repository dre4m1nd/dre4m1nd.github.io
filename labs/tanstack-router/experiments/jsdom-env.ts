import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})

// 作用：把 jsdom 的浏览器对象挂到 Node 全局，React DOM 与 TanStack Router 才能运行
const g = globalThis as unknown as Record<string, unknown>
g.window = dom.window
g.self = dom.window
g.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
g.HTMLElement = dom.window.HTMLElement
// 作用：jsdom 没实现滚动，用空函数占位避免 Router 的滚动恢复报警
g.scrollTo = () => {}
g.scrollBy = () => {}
g.IS_REACT_ACT_ENVIRONMENT = true
