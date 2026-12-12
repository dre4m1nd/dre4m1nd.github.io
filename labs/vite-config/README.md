# vite-config-lab

「Vite 8 配置全解」的可复现实验。
配套文章：[Vite 8 配置全解](/2026/12/vite-config/)。

一个最小项目，验证五类配置：

| 实验 | 文章章节 | 看什么 |
| --- | --- | --- |
| dev / prod / base 构建 | 4、10 | 单次构建耗时、dist 文件、`/blog/` 资源前缀 |
| define 与 env | 6 | `VITE_APP_NAME` 是否进 bundle；无前缀 secret 是否泄露 |
| alias | 7 | `@/greet.js` 能否解析，产物是否包含哨兵字符串 |
| 资源内联 | 7 | `assetsInlineLimit: 1024` 下 small.svg 内联、big.svg 落文件 |
| codeSplitting | 5 | `codeSplitting.groups` 是否拆出 vendor chunk |
| dev proxy | 3 | `/api/hello?x=1` 是否被 rewrite 成 `/hello?x=1` |

## 运行

```bash
npm install
npm test
```

脚本用 Vite 的 Node API（`build()` / `createServer()`），构建到 `dist-dev`、`dist-prod`、`dist-base`；dev server 用 5199 端口，mock 后端用 8787，跑完自动关闭。

## 环境

- Node.js 26.14.0
- Vite 8.4.2（Rolldown 1.x / Oxc / Lightning CSS）
- 单次构建，不含 `npm install`；绝对耗时只说明本项目规模，不能当框架性能基准。

## 原始输出

`logs/run.txt` 是 `npm test` 的完整输出。
