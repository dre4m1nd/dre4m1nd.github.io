// 用 react-dom/server 的 renderToString 实测每个库的 SSR 渲染
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
process.env.NODE_ENV = 'production'

const root = path.resolve(import.meta.dirname, '..')
const esbuild = path.join(root, 'node_modules', '.bin', 'esbuild')
const require = createRequire(import.meta.url)
const apps = ['antd', 'mui', 'mantine', 'chakra', 'shadcn']

console.log('库        HTML 字节数  <style> 标签  内联样式字节  dialog 内容进 HTML')
for (const app of apps) {
  const dir = path.join(root, 'apps', app)
  const out = path.join(dir, 'out', 'ssr.cjs')
  const notes = []
  try {
    execFileSync(esbuild, ['src/ssr.tsx', '--bundle', '--platform=node', '--format=cjs',
      '--jsx=automatic', '--define:process.env.NODE_ENV=\"production\"', '--outfile=' + out, '--log-level=error'], { cwd: dir })
    delete require.cache[require.resolve(out)]
    const mod = require(out)
    const html = mod.render()
    const styleCount = (html.match(/<style/g) || []).length
    const styleBytes = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce((a, m) => a + m[1].length, 0)
    const hasDialog = html.includes('确认删除')
    console.log(`${app.padEnd(8)}  ${String(html.length).padStart(7)}   ${String(styleCount).padStart(6)}   ${String(styleBytes).padStart(8)}     ${String(hasDialog)}`)
  } catch (e) {
    const msg = (e.stderr ? e.stderr.toString() : e.message).split('\n').filter(Boolean)[0] || String(e)
    console.log(`${app.padEnd(8)}  ERROR: ${msg.slice(0, 140)}`)
  }
}
