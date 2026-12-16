# ui-libs-lab

「React 入门 10：UI 组件库测评」的可复现实验。
配套文章：[React 入门 10](/2026/12/ui-libs/)。

同一组 5 个组件（Button、Input、Select、Table、Dialog）分别用五套 React UI 方案实现：

| 库 | 版本 | 入口 |
| --- | --- | --- |
| Ant Design | 6.7.4 | `apps/antd` |
| MUI | 9.6.0 (+ @emotion/react 11.14.0, @emotion/styled 11.14.1) | `apps/mui` |
| Mantine | 9.9.1 (+ @mantine/hooks 9.9.1) | `apps/mantine` |
| Chakra UI | 3.38.0 (+ @emotion/react 11.14.0) | `apps/chakra` |
| shadcn/ui 风格 | Radix 1.3.4 / 2.4.4 + Tailwind 4.3.5 | `apps/shadcn` |

`baseline/` 是只含 react + react-dom 的最小应用，用来给包体与依赖规模做底噪。

所有应用源码与主题定制代码都是 **TypeScript strict**（`src/App.tsx`、`src/a11y.tsx`、`src/ssr.tsx`、`src/main.tsx`、`src/theme.tsx`；shadcn 的 `components/ui/*.tsx` + `lib/utils.ts`），tsconfig 在各自目录下，`tsc@7.0.2 --noEmit` 全部通过。

## 运行

```bash
npm install                     # 根目录：esbuild / jsdom / user-event / typescript / @types
npm run typecheck               # 六个工程（baseline + 五库）的 strict tsc --noEmit
npm run measure                 # 重新构建五个应用，统计 JS/CSS 原始与 gzip 大小
npm run deps                    # 生产依赖包数量 + node_modules 体积（含基线对比）
npm run ssr                     # react-dom/server renderToString 实测
npm run a11y                    # jsdom + user-event 键盘/无障碍实测
```

每个应用目录先 `npm install` 一次（`labs/ui-libs/apps/<name>` 与 `baseline/` 各自独立的 node_modules）。

脚本里的构建命令、统计口径：
- 包体：每个应用独立 `vite build`，读 `dist/assets` 下 `.js`/`.css` 文件，gzip 用 Node `zlib.gzipSync`，与 Vite 自己打印的 gzip 数字可能有 1~2 kB 偏差（口径不同，脚本内统一用 zlib）。
- 依赖：`npm ls --all --omit=dev --parseable` 的路径条数（去掉根目录）与各包目录体积之和。
- SSR：esbuild 把 `src/ssr.tsx` 打成 CJS，`NODE_ENV=production`，用 `react-dom/server` 的 `renderToString`。
- 无障碍：esbuild 把 `src/a11y.tsx` 打成 CJS，jsdom 26.1.0 + `@testing-library/user-event` 14.6.1；场景是「页面按钮点击打开 Dialog / Esc 关闭 / Tab 12 次 / Button Enter+Space / Select 键盘打开」。
- 行数：`App.tsx` 与 shadcn 自写组件的有效行（去掉 import/export、空行）。

## 原始输出

- `logs/typecheck.txt`：五库 + baseline 的 strict tsc 结果
- `logs/bundle.txt`：包体统计（含 baseline）
- `logs/deps.txt`：依赖包数量、体积、最大的三个包
- `logs/ssr.txt`：SSR HTML 字节数、`<style>` 数量、内联样式字节数
- `logs/a11y.txt`：键盘无障碍实测逐库输出
- `logs/loc.txt`：同组组件的代码行数
- `logs/versions.txt`：本次实测的完整版本清单

## 已知限制

- **Tailwind 扫描范围会影响 CSS 数字**：Tailwind v4 自动扫描项目里未被 `.gitignore` 忽略的文件。`dist/` 未被忽略时，上一次构建产物会被再扫描，shadcn 的 CSS 会从 12.5 kB（3.3 kB gzip）虚涨到 28.1 kB（5.3 kB gzip）。仓库根 `.gitignore` 已加 `labs/**/dist/`，`logs/bundle.txt` 是加回 `.gitignore` 之后的数字。
- **shadcn/ui 组件为手写等价实现**：`npx shadcn init` 能建出 Vite + Tailwind 工程，但拉组件 registry 时 `https://ui.shadcn.com/r/...` 超时（ETIMEDOUT）。`apps/shadcn/src/components/ui/*` 按 shadcn 公开结构用 Radix + Tailwind v4 手写（按钮 / 输入 / 表格 / 对话框 / 下拉选择），用于对比是等价的源码复制模式，不是官方 CLI 产物。
- **antd 的焦点锁在 jsdom 里无法判定**：它的 `useLockFocus` 用 `isVisible()` 先过滤可聚焦元素，jsdom 没有布局，元素列表为空，Tab 测试会「逃出」。这不是缺陷结论，需要真实浏览器复核。
- **MUI / Chakra 的 SSR `<style>` 数量与 Emotion 的样式插入顺序有关**，与组件复杂度无关。
- **TypeScript 版本 7.0.2**：类型检查能挡住配置错误（Mantine 的 `defaultRadius`、`ChakraProvider` 必填的 `value`），但 `skipLibCheck: true` 下不检查依赖自身 `.d.ts` 的内部问题。
- **jsdom 的 `Esc` 关闭**：antd 节点保留在 DOM 中但 `display:none`（过渡动画不触发 transitionend），其余四库直接卸载。
