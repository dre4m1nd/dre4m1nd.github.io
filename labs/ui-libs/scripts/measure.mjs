// 逐个应用重新构建，统计 dist 产物的 JS/CSS 原始大小与 gzip 大小
import { execSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import path from 'node:path'

const apps = ['baseline', 'antd', 'mui', 'mantine', 'chakra', 'shadcn']
const root = path.resolve(import.meta.dirname, '..')
const rows = []
for (const app of apps) {
  const dir = app === 'baseline' ? path.join(root, 'baseline') : path.join(root, 'apps', app)
  execSync('npm run build', { cwd: dir, stdio: 'pipe' })
  const assets = path.join(dir, 'dist', 'assets')
  const files = readdirSync(assets)
  const js = files.filter(f => f.endsWith('.js'))
  const css = files.filter(f => f.endsWith('.css'))
  const sum = arr => arr.reduce((a, f) => a + statSync(path.join(assets, f)).size, 0)
  const gz = arr => arr.reduce((a, f) => a + gzipSync(readFileSync(path.join(assets, f))).length, 0)
  rows.push({
    app,
    jsRaw: sum(js), jsGz: gz(js),
    cssRaw: sum(css), cssGz: gz(css),
    totalGz: gz(js) + gz(css),
    files: files.length,
    biggest: js.map(f => `${f} ${(statSync(path.join(assets, f)).size / 1024).toFixed(1)}kB`).join(', '),
  })
}
const kb = n => (n / 1024).toFixed(1)
console.log('库        JS raw(kB)  JS gzip(kB)  CSS raw(kB)  CSS gzip(kB)  合计 gzip(kB)  产物文件')
for (const r of rows) {
  console.log(`${r.app.padEnd(8)}  ${kb(r.jsRaw).padStart(8)}   ${kb(r.jsGz).padStart(8)}   ${kb(r.cssRaw).padStart(9)}   ${kb(r.cssGz).padStart(9)}      ${kb(r.totalGz).padStart(8)}      ${r.files}`)
}
