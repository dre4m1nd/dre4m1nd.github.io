// 统计每个应用的生产依赖闭包（包数量 + node_modules 体积），与 react+react-dom 基线对比
import { execSync } from 'node:child_process'
import { statSync, readdirSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const apps = ['baseline', 'antd', 'mui', 'mantine', 'chakra', 'shadcn']

function prodClosure(dir) {
  const out = execSync('npm ls --all --omit=dev --parseable', { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString()
  const paths = out.trim().split('\n').filter(Boolean)
  const rootPath = paths.shift()
  return { count: paths.length, paths, rootPath }
}
function dirSize(p) {
  let total = 0
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const q = path.join(p, e.name)
    if (e.isDirectory()) total += dirSize(q)
    else if (e.isFile()) total += statSync(q).size
  }
  return total
}
const rows = []
for (const app of apps) {
  const dir = path.join(root, app === 'baseline' ? 'baseline' : path.join('apps', app))
  const { count, paths } = prodClosure(dir)
  // 依赖包目录 = 去掉根应用本身那一行
  const pkgPaths = paths.filter(p => p !== path.join(dir, 'node_modules'))
  const size = pkgPaths.reduce((a, p) => a + dirSize(p), 0)
  rows.push({ app, count, size })
}
const base = rows[0]
const mb = n => (n / 1024 / 1024).toFixed(2)
console.log('应用        生产依赖包数（含 react/react-dom）  依赖体积 MB（含 react/react-dom）  相对基线 +包数/+MB')
for (const r of rows) {
  const dCount = r.app === 'baseline' ? 0 : r.count - base.count
  const dSize = r.app === 'baseline' ? 0 : r.size - base.size
  console.log(`${r.app.padEnd(10)}  ${String(r.count).padStart(6)}                       ${mb(r.size).padStart(8)}                       ${r.app === 'baseline' ? '-' : `+${dCount} / +${mb(dSize)}`}`)
}

// 各应用生产依赖闭包里体积最大的 3 个包
console.log('\n# 各应用生产依赖里体积最大的 3 个包')
for (const app of apps.slice(1)) {
  const dir = path.join(root, 'apps', app)
  const { paths } = prodClosure(dir)
  const pkgs = paths.filter((p) => p !== path.join(dir, 'node_modules'))
  const top = pkgs
    .map((p) => ({ name: p.split('node_modules' + path.sep).pop(), size: dirSize(p) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 3)
  console.log(app.padEnd(8), top.map((t) => `${t.name} ${mb(t.size)}MB`).join(', '))
}
