// 作用：按顺序跑完实验并输出 logs/run.txt 的全部内容
// 运行：node experiments/run-all.ts
import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'

const root = process.cwd()
const bin = (name: string): string => join(root, 'node_modules', '.bin', name)

interface RunResult {
  label: string
  status: number | null
  out: string
}

function run(label: string, cmd: string, args: string[], opts: SpawnSyncOptions = {}): RunResult {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
  return { label, status: r.status, out }
}

let failures = 0
const expectZero = (r: RunResult): void => {
  if (r.status !== 0) {
    failures++
    console.log(`[FAIL] ${r.label} exit=${r.status}\n${r.out}\n`)
  }
}

// 1. 构建并生成 routeTree.gen.ts（同时打开 autoCodeSplitting）
const build = run('build', bin('vite'), ['build'])
expectZero(build)

console.log('== 文件路由生成 ==')
const treeFile = join(root, 'src/routeTree.gen.ts')
if (existsSync(treeFile)) {
  const tree = readFileSync(treeFile, 'utf8')
  const block = tree.match(/interface FileRoutesByPath \{([\s\S]*?)\n {2}\}/)?.[1] ?? ''
  const paths = [...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1])
  console.log(`routeTree.gen.ts 大小: ${tree.length} 字节, 生成路由数: ${paths.length}`)
  console.log(`FileRoutesByPath 键: ${paths.join(', ')}`)
} else {
  failures++
  console.log('routeTree.gen.ts 未生成')
}

// 2. tsc 合法样本（应为 0 错误）
const okTypes = run('typecheck', bin('tsc'), ['--noEmit', '--pretty', 'false'])
console.log('\n== 类型检查：合法样本 ==')
console.log(`tsc --noEmit exit=${okTypes.status}${okTypes.out ? `\n${okTypes.out}` : ', 0 错误'}`)
expectZero(okTypes)

// 3. tsc 非法样本（应报错，逐条列出）
const badTypes = run('type-errors', bin('tsc'), ['-p', 'experiments/tsconfig.type-errors.json', '--pretty', 'false'])
console.log('\n== 类型检查：非法样本（预期报错）==')
const lines = badTypes.out.split('\n').filter(Boolean)
const errorLines = lines.filter((l) => /^experiments\/type-errors\.tsx\(\d+,\d+\): error TS/.test(l))
console.log(`tsc exit=${badTypes.status}, 报错行数: ${errorLines.length}`)
for (const l of errorLines) console.log(l)

// 4. jsdom 运行时
const runtime = run('runtime', bin('tsx'), ['experiments/runtime.tsx'], { env: { ...process.env, NODE_ENV: 'test' } })
console.log('\n' + runtime.out)
if (runtime.status !== 0) {
  failures++
  console.log(`[FAIL] runtime exit=${runtime.status}`)
}

// 5. 关闭 autoCodeSplitting 再构建一次，对比分包
const noSplit = run('build-nosplit', bin('vite'), ['build', '--outDir', 'dist-nosplit'], {
  env: { ...process.env, AUTO_SPLIT: '0' },
})
expectZero(noSplit)

interface Asset {
  file: string
  raw: number
  gzip: number
}

const listJs = (dir: string): Asset[] => {
  const assets = join(root, dir, 'assets')
  if (!existsSync(assets)) return []
  return readdirSync(assets)
    .filter((f) => f.endsWith('.js'))
    .map((f) => {
      const buf = readFileSync(join(assets, f))
      return { file: f, raw: buf.length, gzip: gzipSync(buf).length }
    })
    .sort((a, b) => b.raw - a.raw)
}
const fmt = (n: number): string => `${(n / 1024).toFixed(1)} KB`

console.log('\n== 自动代码分割（vite build）==')
const variants: [string, string][] = [['dist', 'autoCodeSplitting: true'], ['dist-nosplit', 'autoCodeSplitting: false']]
for (const variant of variants) {
  const files = listJs(variant[0])
  const totalRaw = files.reduce((n, f) => n + f.raw, 0)
  const totalGzip = files.reduce((n, f) => n + f.gzip, 0)
  console.log(`\n[${variant[1]}] JS 文件数: ${files.length}, 原始合计: ${fmt(totalRaw)}, gzip 合计: ${fmt(totalGzip)}`)
  for (const f of files) console.log(`  ${f.file}  ${fmt(f.raw)} (gzip ${fmt(f.gzip)})`)
}

console.log(failures === 0 ? '\n全部通过' : `\n失败项: ${failures}`)
process.exit(failures === 0 ? 0 : 1)
