// jsdom + @testing-library/user-event：五库的键盘交互与无障碍属性实测
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { JSDOM, VirtualConsole } from 'jsdom'
import userEvent from '@testing-library/user-event'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const esbuild = path.join(root, 'node_modules', '.bin', 'esbuild')
const require = createRequire(import.meta.url)
const apps = ['antd', 'mui', 'mantine', 'chakra', 'shadcn']
const sleep = ms => new Promise(r => setTimeout(r, ms))
const desc = el => {
  if (!el) return 'null'
  const tag = el.tagName.toLowerCase()
  const role = el.getAttribute?.('role')
  const label = el.getAttribute?.('aria-label') || (el.textContent || '').trim().slice(0, 12)
  return `${tag}${role ? `[role=${role}]` : ''}${label ? ` "${label}"` : ''}`
}

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
  })
  const w = dom.window
  w.matchMedia ||= () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })
  w.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
  w.IntersectionObserver ||= class { observe() {} unobserve() {} disconnect() {} }
  w.Element.prototype.scrollIntoView ||= () => {}
  w.Element.prototype.hasPointerCapture ||= () => false
  w.Element.prototype.releasePointerCapture ||= () => {}
  const gcs = w.getComputedStyle.bind(w)
  Object.defineProperty(w, 'getComputedStyle', { value: (elt) => gcs(elt), writable: true, configurable: true })
  for (const k of Object.getOwnPropertyNames(w)) {
    if (k === 'window' || k === 'document' || k === 'navigator' || /^[A-Z]/.test(k) || ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia', 'location', 'history', 'customElements'].includes(k)) {
      try {
        const v = w[k]
        if (v !== undefined) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
      } catch {}
    }
  }
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true })
  return dom
}

for (const app of apps) {
  const dir = path.join(root, 'apps', app)
  const out = path.join(dir, 'out', 'a11y.cjs')
  console.log(`\n===== ${app} =====`)
  try {
    execFileSync(esbuild, ['src/a11y.tsx', '--bundle', '--platform=node', '--format=cjs',
      '--jsx=automatic', '--outfile=' + out, '--log-level=error', '--loader:.css=empty'], { cwd: dir })
    const dom = setupDom()
    const u = dom.window.document
    delete require.cache[require.resolve(out)]
    const mod = require(out)
    const el = u.getElementById('root')
    let unmount
    await mod.act(async () => { unmount = mod.mountA11y(el) })
    const user = userEvent.setup({ document: u })

    // 1) Button 键盘激活
    const save = u.querySelector('#save')
    save.focus()
    await mod.act(async () => { await user.keyboard('{Enter}') })
    const afterEnter = u.querySelector('#clicks')?.textContent
    await mod.act(async () => { await user.keyboard(' ') })
    const afterSpace = u.querySelector('#clicks')?.textContent
    console.log(`[Button] Enter 后 clicks=${afterEnter}，Space 后 clicks=${afterSpace}`)

    // 2) Dialog：点击打开 → 焦点去哪
    const trigger = u.querySelector('#open')
    await mod.act(async () => { await user.click(trigger) })
    await mod.act(async () => { await sleep(30) })
    const findDialog = () => u.querySelector('[role="dialog"], [role="alertdialog"]')
    let dialog = findDialog()
    console.log(`[Dialog] 打开后 role=dialog 存在=${!!dialog}，标签=${dialog ? (u.getElementById(dialog.getAttribute('aria-labelledby') || '')?.textContent || dialog.getAttribute('aria-label') || '(无)') : '-'}`)
    const activeAfterOpen = u.activeElement
    console.log(`[Dialog] 打开后 activeElement=${desc(activeAfterOpen)}，焦点在 dialog 内=${dialog ? dialog.contains(activeAfterOpen) : false}`)

    // 3) Esc 关闭 + 焦点还原
    await mod.act(async () => { await user.keyboard('{Escape}') })
    await mod.act(async () => { await sleep(600) })
    dialog = findDialog()
    const closed = !dialog
    console.log(`[Dialog] Esc 后已关闭=${closed}，activeElement=${desc(u.activeElement)}，焦点回到触发按钮=${u.activeElement === trigger}`)
    if (dialog) {
      let node = dialog, hiddenBy = 'none'
      while (node && node !== u.body) {
        if (node.getAttribute?.('aria-hidden') === 'true') { hiddenBy = 'aria-hidden'; break }
        if (u.defaultView.getComputedStyle(node).display === 'none') { hiddenBy = 'display:none'; break }
        node = node.parentElement
      }
      console.log(`[Dialog] Esc 后节点仍在 DOM，隐藏方式=${hiddenBy}`)
    }

    // 5) Select：role 与键盘打开
    const combo = u.querySelector('[role="combobox"]') || u.querySelector('select') || u.querySelector('[aria-haspopup="listbox"]')
    if (combo) {
      console.log(`[Select] 触发元素=${desc(combo)} aria-haspopup=${combo.getAttribute('aria-haspopup')} aria-expanded=${combo.getAttribute('aria-expanded')}`)
      combo.focus()
      await mod.act(async () => { await user.keyboard('{ArrowDown}') })
      await mod.act(async () => { await sleep(80) })
      let listbox = u.querySelector('[role="listbox"]')
      console.log(`[Select] 按 ArrowDown 后 listbox 存在=${!!listbox}${listbox ? `，选项数=${u.querySelectorAll('[role="option"]').length}` : ''}`)
      if (!listbox) {
        await mod.act(async () => { await user.keyboard('{Enter}') })
        await mod.act(async () => { await sleep(80) })
        listbox = u.querySelector('[role="listbox"]')
        console.log(`[Select] 按 Enter 后 listbox 存在=${!!listbox}${listbox ? `，选项数=${u.querySelectorAll('[role="option"]').length}` : ''}`)
      }
      if (!listbox) {
        await mod.act(async () => { await user.click(combo) })
        await mod.act(async () => { await sleep(80) })
        listbox = u.querySelector('[role="listbox"]')
        console.log(`[Select] 点击后 listbox 存在=${!!listbox}${listbox ? `，选项数=${u.querySelectorAll('[role="option"]').length}` : ''}`)
      }
    } else {
      console.log('[Select] 未找到 combobox/select/listbox 触发元素')
    }

    // 4) 焦点陷阱：新挂载一个初始打开的实例，Tab 12 次
    await mod.act(async () => { unmount?.() })
    const el2 = u.createElement('div')
    u.body.appendChild(el2)
    let unmount2
    await mod.act(async () => { unmount2 = mod.mountA11y(el2, true) })
    await mod.act(async () => { await sleep(60) })
    dialog = findDialog()
    if (dialog) {
      let escape = null
      for (let i = 1; i <= 12; i++) {
        await mod.act(async () => { await user.keyboard('{Tab}') })
        if (!dialog.contains(u.activeElement)) { escape = { i, el: desc(u.activeElement) }; break }
      }
      console.log(`[Dialog] Tab 12 次焦点陷阱：${escape ? `第 ${escape.i} 次逃出到 ${escape.el}` : '未逃出，始终在 dialog 内'}`)
    } else {
      console.log('[Dialog] 初始打开实例未渲染出 dialog')
    }
    await mod.act(async () => { unmount2?.() })

    await mod.act(async () => { unmount?.() })
    dom.window.close()
  } catch (e) {
    console.log(`ERROR: ${(e.stack || e.message || String(e)).split('\n').slice(0, 4).join(' | ')}`)
  }
}
process.exit(0)
