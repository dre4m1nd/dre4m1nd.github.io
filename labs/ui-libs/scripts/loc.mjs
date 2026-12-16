// 同一组 5 组件（Button/Input/Select/Table/Dialog）的代码行数
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
const root = path.resolve(import.meta.dirname, '..')
const apps = ['antd', 'mui', 'mantine', 'chakra', 'shadcn']
const count = s => s.split('\n').filter(l => l.trim() && !l.trim().startsWith('import ') && !l.trim().startsWith('export ')).length
console.log('库         App.tsx 有效行（不含 import/export）   src 总有效行（含自写组件）')
for (const app of apps) {
  const dir = path.join(root, 'apps', app, 'src')
  const appSrc = readFileSync(path.join(dir, 'App.tsx'), 'utf8')
  let total = count(appSrc)
  if (app === 'shadcn') {
    for (const f of readdirSync(path.join(dir, 'components/ui'))) total += count(readFileSync(path.join(dir, 'components/ui', f), 'utf8'))
    total += count(readFileSync(path.join(dir, 'lib/utils.ts'), 'utf8'))
  }
  console.log(`${app.padEnd(8)}  ${String(count(appSrc)).padStart(4)}                              ${String(total).padStart(4)}`)
}
