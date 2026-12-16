// strict TypeScript 检查五个应用与 baseline（tsc --noEmit）
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const tsc = path.join(root, 'node_modules', '.bin', 'tsc')
const projects = [
  ['baseline', path.join(root, 'baseline')],
  ...['antd', 'mui', 'mantine', 'chakra', 'shadcn'].map((a) => [a, path.join(root, 'apps', a)]),
]
let failed = 0
for (const [name, dir] of projects) {
  try {
    execFileSync(tsc, ['-p', 'tsconfig.json'], { cwd: dir, stdio: 'pipe' })
    console.log(`${name.padEnd(8)} strict tsc --noEmit OK`)
  } catch (e) {
    failed++
    console.log(`${name.padEnd(8)} FAILED:\n${(e.stdout?.toString() || '') + (e.stderr?.toString() || e.message)}`)
  }
}
process.exit(failed ? 1 : 0)
