---
title: React 入门 10：UI 组件库测评——Ant Design、MUI、Mantine、Chakra 与 shadcn/ui 实测
date: 2026-12-16 21:26:10
description: 同一组 5 个组件（Button / Input / Select / Table / Dialog）放进同一个 Vite 模板，用 TypeScript strict（tsc 7.0.2 全过）实现，实测五套 React UI 组件库：Ant Design 6.7.4、MUI 9.6.0、Mantine 9.9.1、Chakra UI 3.38.0、shadcn/ui（Radix + Tailwind v4）。合计 gzip 111.2~267.5 kB（React 底噪 65.9 kB）；生产依赖 +20~+153 个包、+14.7~+74.4 MB；SSR 内联样式 0~65.9 kB；jsdom 键盘测试五库都有 role=dialog、焦点移入、Esc 关闭、Button Enter/Space 激活，四库 Tab 12 次不出 Dialog，shadcn/Radix 需用 DialogTrigger 才能把焦点还给触发按钮；Select 四库 ArrowDown 可开、antd 要 Enter/Space。
categories:
  - 技术
tags:
  - 专栏
  - React 入门
  - React
  - UI 组件库
cover: /img/2026/12/ui-libs.jpg
---

> 这是「React 入门」专栏的第 10 篇，上一篇是 [TanStack Query：缓存、失效、竞态与分页](/2026/12/tanstack-query/)。
>
> 这篇把五套主流 React UI 方案放进同一个 Vite 模板、用同一组五个组件（Button、Input、Select、Table、Dialog）、**一律 TypeScript strict**（`tsc --noEmit` 六个工程全过）逐一实测：**Ant Design 6.7.4、MUI 9.6.0、Mantine 9.9.1、Chakra UI 3.38.0、shadcn/ui（Radix + Tailwind v4）**。不比较「谁好看」——口味无法复现；只量可复现的东西：同一个页面被打包后多大、装了多少个依赖包、服务端 `renderToString` 吐出什么、用键盘操作时焦点在哪，以及写这五个组件各要多少行 TSX。
>
> 前列结论：合计 gzip 最小的是 **shadcn 111.2 kB**、最大的是 **antd 267.5 kB**（React 自身底噪 65.9 kB）；依赖最轻的是 **Mantine（+20 包 / +14.74 MB）**，最重的是 **antd（+70 包 / +74.40 MB）**，包数最多的是 **Chakra（+153 个包）**；SSR 时 Emotion 系（MUI / Chakra）在 HTML 里内联了 **21.2 kB / 65.9 kB 的 `<style>`**，antd 与 shadcn 是 0。

## 1. 结论先行

| 指标 | Ant Design 6.7.4 | MUI 9.6.0 | Mantine 9.9.1 | Chakra UI 3.38.0 | shadcn/ui（Radix + Tailwind） |
| --- | --- | --- | --- | --- | --- |
| 样式机制 | CSS-in-JS 运行时（@ant-design/cssinjs） | Emotion CSS-in-JS | CSS 变量 + 预生成 CSS | Emotion CSS-in-JS（Ark UI） | Tailwind 编译期 + 源码复制 |
| JS gzip | **267.5 kB** | 131.4 kB | 121.1 kB | 168.4 kB | **107.9 kB** |
| CSS gzip | 0（运行时注入） | 0（运行时注入） | 38.5 kB | 0（运行时注入） | **3.3 kB** |
| 合计 gzip | **267.5 kB** | 131.4 kB | 159.6 kB | 168.4 kB | **111.2 kB** |
| 生产依赖包数（相对基线） | +70 | +82 | **+20** | +153 | +38 |
| 依赖体积（相对基线） | **+74.40 MB** | +24.44 MB | **+14.74 MB** | +29.66 MB | +39.21 MB |
| SSR 内联 `<style>` | 0 个 / 0 B | 26 个 / 21,163 B | 2 个 / 819 B | 26 个 / 65,865 B | 0 个 / 0 B |
| 写法有效行数（不含 import） | 38 | 46 | **33** | **77** | 46（自写组件共 151） |
| Dialog 键盘 | role/Esc/焦点移入 ✓，焦点还原 ✓ | 全 ✓ | 全 ✓ | 全 ✓ | 全 ✓，但焦点还原依赖 `DialogTrigger` |
| Select 键盘展开 | 需 Enter/Space | ArrowDown ✓ | ArrowDown ✓ | ArrowDown ✓ | ArrowDown ✓ |

三条判断：

1. **没有「最好」，只有「样式机制决定了成本落在哪」**：CSS-in-JS 系（antd / MUI / Chakra）把样式算进 JS 包体并在 SSR 时内联；Mantine 把 CSS 放在独立文件里但一次全量引入；shadcn 把组件源码复制进你的仓库，包体只算你用到的类。
2. **组件库的「重」主要不是代码量，是依赖闭包**：antd 的 +74 MB 里有 49.8 MB 是 antd 本体、10.6 MB 是 `@ant-design/icons`；shadcn 的 +39 MB 里 35.7 MB 是 `lucide-react`。包体积和装机体积是两笔账。
3. **无障碍默认值五库都在线**，但细节有差：Radix 的 Dialog 在「外部按钮控制 open」时不会把焦点还给那个按钮（要包 `DialogTrigger`）；antd 的 Select 用 Enter/Space 展开而不是 ArrowDown。

## 2. 先补两个基础：样式机制与无障碍

评测里最容易看成「玄学」的两块，先把概念说清楚。

### 2.1. 三种样式机制

| 机制 | 样式写在哪 | 什么时候进浏览器 | 代表库 |
| --- | --- | --- | --- |
| **CSS-in-JS（运行时）** | 写在 JS 组件里，运行时把规则插成 `<style>` | 组件渲染时插入（`useInsertionEffect`） | antd、MUI（Emotion）、Chakra（Emotion） |
| **CSS 变量 + 预生成 CSS** | 一份独立 CSS 文件，主题通过 CSS 变量覆盖 | 打进 CSS 产物或服务端输出 | Mantine |
| **原子类编译（Tailwind）** | 写在 `className` 里的工具类字符串 | 构建时扫描源码生成 CSS | shadcn/ui |

这三种机制直接决定：CSS-in-JS 的样式逻辑和主题是一条条 JS 代码，因此**JS 包变大、SSR 要收集样式**；Tailwind 只生成你用到的类，因此**CSS 很小**；Mantine 的 `styles.css` 是整份预生成文件，**CSS 不小但按需加载/覆盖方便**。

### 2.2. 无障碍要看什么

一个 Dialog 的键盘体验由五件事组成：

1. **语义角色**：元素有没有 `role="dialog"` / `role="alertdialog"`，有没有可访问名称（`aria-labelledby` 指向标题）。
2. **焦点移入**：打开后焦点是否进入对话框内，而不是留在页面按钮上。
3. **焦点陷阱（focus trap）**：Tab 在对话框内循环，不会跑到背景页面的输入框上。
4. **Escape 关闭**：按 Esc 能关闭。
5. **焦点还原**：关闭后焦点回到打开它的那个按钮，而不是掉到 `body`。

Select 的键盘约定是 ARIA combobox 模式：触发器带 `role="combobox"` 与 `aria-haspopup="listbox"`，按方向键/Enter 展开 `role="listbox"`，选项是 `role="option"`。

## 3. 测评方法

```bash
# 每个应用独立安装、独立构建
cd labs/ui-libs/apps/antd && npm install && npm run build
# 根目录统一统计
cd labs/ui-libs && npm install
npm run typecheck # 五个应用 + baseline 的 strict tsc --noEmit
npm run measure   # 包体（zlib gzip）
npm run deps      # 生产依赖闭包
npm run ssr       # renderToString
npm run a11y      # jsdom 键盘测试
```

- **同一组组件、同一个模板**：五个应用都是 Vite 8.4.3 + React 19.3.1 + TypeScript 7.0.2（strict），每个 `App.tsx` 渲染 Button、Input、Select、Table（3 行 2 列）、Dialog（默认打开）。
- **语言口径**：源码、主题定制（`src/theme.tsx`）和文中示例一律 TypeScript，`typescript@7.0.2` 的 `tsc --noEmit` 在六个工程（五个库 + baseline）的 `src` 全部通过；类型来自各库自己的 `.d.ts`。TS 也直接挡过配置错误：Mantine 主题字段是 `defaultRadius` 而不是 `radius`，`ChakraProvider` 的 `value: SystemContext` 是必填（不传 tsc 即报错，不等到运行时才抛 `_config` 异常）。
- **另有 baseline**：一个只渲染 `<div>baseline</div>` 的 Vite 应用，量 React + ReactDOM 的底噪（JS 65.9 kB gzip）。
- **包体口径**：`vite build` 产物里所有 JS/CSS 文件原始大小 + `zlib.gzipSync` 压缩后大小。CSS-in-JS 库的构建产物里没有 CSS 文件是正常现象——样式在运行时注入，它的成本在 JS 和 SSR HTML 里。
- **依赖口径**：`npm ls --all --omit=dev --parseable` 的包路径数（去掉根目录），体积是该闭包里各包目录的字节和；基线是只装 react + react-dom 的 3 个包 / 7.94 MB。
- **SSR 口径**：`react-dom/server` 的 `renderToString`，`NODE_ENV=production`，统计 HTML 字节数、`<style>` 标签数与内联 CSS 字节数。
- **无障碍口径**：jsdom 26.1.0 + `@testing-library/user-event` 14.6.1（模拟真实按键事件与 Tab 焦点移动）。结论受 jsdom 限制的地方会单独标明。

版本：TypeScript 7.0.2、React 19.3.1、Vite 8.4.3、Node 26.14.0；Ant Design 6.7.4、@mui/material 9.6.0（Emotion 11.14.x）、@mantine/core 9.9.1、@chakra-ui/react 3.38.0、Radix Dialog 1.3.4 / Select 2.4.4、Tailwind 4.3.5、lucide-react 1.93.0。

**关于 shadcn/ui 的说明**：它不是 npm 上的组件库，CLI（4.24.1）负责把你的组件源码写进仓库。这次实测时 `ui.shadcn.com` 的 registry 请求超时（ETIMEDOUT），所以 `apps/shadcn/src/components/ui/*` 是按 shadcn 公开结构用 Radix + Tailwind v4 **手写的等价实现**（Button / Input / Table / Dialog / Select 五个文件）：对比的是「源码复制 + 原子类」这种模式，不是 CLI 产物。文中 shadcn 的包体数字包含这五个组件文件。

## 4. 五个选手

- **Ant Design 6.7.4**：国内后台管理事实标准。组件最全（表格、表单、日期、上传、Tree、Layout…），自带设计语言；v6 仍用 CSS-in-JS（`@ant-design/cssinjs`），依赖 `dayjs`。`peerDependencies` 放宽到 React `>=18`。
- **MUI 9.6.0**：Material Design 的 React 实现。v9 把 Material 组件和 Emotion 拆开（`@emotion/react`、`@emotion/styled` 是 peer，需要自己装），支持 React 17–19。组件覆盖表单、数据展示、导航、反馈。
- **Mantine 9.9.1**：后起之秀，强调开箱即用的 hooks 和样式 API；`peerDependencies` 直接要求 React `^19.2.0`（这次用 19.3.1 正好）。样式是预生成 CSS + CSS 变量，主题对象化。
- **Chakra UI 3.38.0**：v3 底层换成了 **Ark UI**（Headless 组件库）+ Emotion；`peerDependencies` 是 React `>=18`、`@emotion/react >=11`。API 变成命名空间组合（`Dialog.Root` / `Select.Root` / `Table.Root`），和 v2 不兼容。
- **shadcn/ui**：严格说不是库，是「复制进仓库的组件模板 + Radix 无头组件 + Tailwind」的集合。没有运行时依赖合集，只有你实际引用的 Radix 包；升级靠重新拉取/自己改源码。

## 5. 包体实测

同一组五个组件、生产构建：

```
库        JS raw(kB)  JS gzip(kB)  CSS raw(kB)  CSS gzip(kB)  合计 gzip(kB)  产物文件
baseline     213.4       65.9         0.0         0.0          65.9         1
antd         850.6      267.5         0.0         0.0         267.5         1
mui          424.3      131.4         0.0         0.0         131.4         1
mantine      396.1      121.1       261.6        38.5         159.6         2
chakra       598.4      168.4         0.0         0.0         168.4         1
shadcn       341.7      107.9        12.5         3.3         111.2         2
```

几点读数：

- **React 底噪 65.9 kB gzip**（`baseline` 只渲染一个 `div`）。扣掉它，五套库为这五个组件带来的 JS 约为：antd ~202 kB、Chakra ~103 kB、MUI ~66 kB、Mantine ~55 kB、shadcn ~42 kB。
- **antd 最大**：850.6 kB 原始 JS 里有完整的 CSS-in-JS 运行时、Table/Select/Modal 逻辑、dayjs 以及组件样式代码；它不产出 CSS 文件，全部在 JS 里。
- **MUI 与 Chakra 的 CSS 也是 0**：CSS-in-JS 运行时注入。Chakra 这次的大小（598.4 kB / 168.4 gzip）包含 `defaultSystem`——v3 的 `ChakraProvider` 必须传 `value={defaultSystem}`，整套 design tokens 和 recipes 进了包。
- **Mantine 的 CSS 262 kB 是「全量 styles.css」**：官方文档的默认引入 `import '@mantine/core/styles.css'` 会把所有组件样式一起打进来；换来的是 38.5 kB gzip 的 CSS 文件，而不是 JS 里漂浮的样式代码。
- **shadcn 最小**：Tailwind 只生成用到的类（12.5 kB / 3.3 gzip），JS 只含 Radix Dialog/Select 与 lucide 的两个图标。注意 CSS 体积依赖扫描范围：Tailwind v4 自动扫描项目里未被 `.gitignore` 忽略的文件；`dist/` 若没被忽略，上一次构建产物会被再扫一遍把 CSS「吹大」（这次实测到过 28.1 kB / 5.3 gzip，`.gitignore` 加回 `dist/` 后回到 12.5 kB / 3.3 gzip）。

> 口径提醒：这是「一个页面同时渲染五个组件」的单次构建结果。真实项目里路由级代码分割、按需加载会让每个库的数字都下降；表格用于横向对比，不是「首屏一定加载这么多」。

## 6. 依赖与安装成本

```
应用        生产依赖包数（含 react/react-dom）  依赖体积 MB（含 react/react-dom）  相对基线 +包数/+MB
baseline         3                           7.94                       -
antd            73                          82.34                       +70 / +74.40
mui             85                          32.39                       +82 / +24.44
mantine         23                          22.68                       +20 / +14.74
chakra         156                          37.60                       +153 / +29.66
shadcn          41                          47.15                       +38 / +39.21
```

体积最大的三个包：

```
antd     antd 49.76MB, @ant-design/icons 10.55MB, react-dom 7.69MB
mui      @mui/material 8.30MB, react-dom 7.69MB, @babel/types 2.63MB
mantine  @mantine/core 10.46MB, react-dom 7.69MB, @mantine/hooks 1.38MB
chakra   react-dom 7.69MB, @ark-ui/react 3.19MB, @chakra-ui/react 2.69MB
shadcn   lucide-react 35.65MB, react-dom 7.69MB, tailwind-merge 1.06MB
```

- **antd 的 49.8 MB + `@ant-design/icons` 10.6 MB** 是它依赖重的主因：`antd` 的 npm 包把 ESM/CJS/类型全打进去，icons 包包含全部图标文件。装进 `node_modules` 的体积大，不等于打进 bundle 的体积大（bundle 里只包含实际 import 的部分）。
- **Chakra 的「+153 个包」**：v3 把组件拆到 `@ark-ui/react` 与大量 `@zag-js/*` 状态机小包里（最大的三个包是 react-dom 7.69 MB、@ark-ui/react 3.19 MB、@chakra-ui/react 2.69 MB）；安装包数量多，但总体积 +29.66 MB，反而比 antd 小。
- **Mantine 最省**：+20 个包、+14.74 MB。
- **shadcn 的 +39 MB 几乎全是 `lucide-react`**（35.7 MB 图标库）。shadcn 的 Dialog 里用了一个关闭图标 `XIcon`——就这一个 import 把整个图标包的安装体积带进来了（bundle 仍然只含用到的图标）。
- **React 19 兼容**：五个库都不需要 `--legacy-peer-deps` 就能和 React 19.3.1 一起装；Mantine 9 直接要求 React 19.2+，MUI 支持 17/18/19，antd 与 Chakra 都是 `>=18`。

## 7. 写法对比

同一组五个组件，各库的 `App.tsx` 有效行数（去掉 import/export/空行，含 TS 类型声明）：

```
库        App.tsx 有效行   src 总有效行（含自写组件）
antd        38              38
mui         46              46
mantine     33              33
chakra      77              77
shadcn      46             151
```

- **Mantine 最短（33 行）**：`Select` 用 `data={['北京','上海']}`，`Modal` 用 `opened`/`onClose`，`Table` 用 `Table.Thead/Tr/Th`；`MantineProvider` 在入口包一层即可；`Select` 的 `onChange` 接收 `string | null`，`useState<string | null>` 就能对齐。
- **Chakra 最长（77 行）**：v3 的组合式 API 把「触发器 / 内容 / 指示器 / 隐藏原生 select」全部展开，`Select` 还要先 `createListCollection`：

```tsx
const cities = createListCollection({
  items: [
    { label: '北京', value: '北京' },
    { label: '上海', value: '上海' },
    { label: '广州', value: '广州' },
  ],
})
// ...
<Select.Root collection={cities} value={city ? [city] : []} onValueChange={(e) => setCity(e.value[0] ?? null)}>
  <Select.HiddenSelect />
  <Select.Control>
    <Select.Trigger><Select.ValueText placeholder="城市" /></Select.Trigger>
    <Select.IndicatorGroup><Select.Indicator /></Select.IndicatorGroup>
  </Select.Control>
  <Select.Positioner>
    <Select.Content>
      {cities.items.map((item) => (
        <Select.Item item={item} key={item.value}>{item.label}<Select.ItemIndicator /></Select.Item>
      ))}
    </Select.Content>
  </Select.Positioner>
</Select.Root>
```

- **shadcn 的 App.tsx 46 行，但还有 105 行组件源码**（`components/ui/button.tsx`, `input.tsx`, `table.tsx`, `dialog.tsx`, `select.tsx` 和 `lib/utils.ts` 的 `cn`）——这些源码属于你的仓库，改样式就是改这些文件；表格里 151 行是「一次性总成本」，换来的是完全可控。
- **antd 38 行**：`Modal`、`Table` 的 `columns/dataSource`、`Select` 的 `options` 都是数据驱动，写起来短；`columns` 用 `TableProps<Row>['columns']` 标注。**MUI 46 行**：`TextField`、`MenuItem` 列表、`TableHead/TableBody` 等显式组件名，`Select` 的 `onChange` 事件类型是 `SelectChangeEvent`。
- **Provider**：antd 的 `ConfigProvider` 可选；MUI 的 `ThemeProvider` 可选；Mantine 的 `MantineProvider`、Chakra 的 `ChakraProvider value={defaultSystem}` 需要（Chakra 不传 `value` 在 TypeScript 里就是编译错误，类型要求 `value: SystemContext`）；shadcn 无 Provider。

## 8. 无障碍键盘实测

场景：页面有「打开弹窗」按钮触发 Dialog（初始关闭），Dialog 里有输入框和取消按钮；另有「保存」按钮。用 jsdom + user-event 模拟键盘：

```
库       Button Enter/Space   Dialog role+名称   焦点移入   Esc 关闭   焦点还原   Tab 12 次焦点陷阱       Select 触发角色          ArrowDown 展开
antd     ✓ (1→2)              ✓ 确认删除          ✓          ✓(隐藏)     ✓         第 4 次到 body（jsdom 限制）input[role=combobox]     ✗（Enter 可开）
mui      ✓ (1→2)              ✓ 确认删除          ✓          ✓           ✓         未逃出                   div[role=combobox]      ✓
mantine  ✓ (1→2)              ✓ 确认删除          ✓          ✓           ✓         未逃出                   input[role=combobox]    ✓
chakra   ✓ (1→2)              ✓ 确认删除          ✓          ✓           ✓         未逃出                   button[role=combobox]   ✓
shadcn   ✓ (1→2)              ✓ 确认删除          ✓          ✓           ✗→body     未逃出                   button[role=combobox]   ✓
```

逐条：

- **Button 键盘激活**：五库按 Enter 都让 click 从 0→1，再按 Space 从 1→2。
- **Dialog 语义与名称**：五个 Dialog 都有 `role="dialog"`，可访问名称都是标题「确认删除」。
- **焦点移入**：五库打开后焦点都在 Dialog 内（antd / MUI / Chakra 落在 dialog 容器本身，Mantine 落在关闭按钮，shadcn 落在第一个输入框）。
- **Esc 关闭**：MUI / Mantine / Chakra / shadcn 直接从 DOM 移除；antd 关闭后节点仍在 DOM 但 `display: none`（过渡动画在 jsdom 不触发 transitionend），焦点已经回到「打开弹窗」按钮——按关闭生效处理。
- **焦点还原**：antd / MUI / Mantine / Chakra 四库把焦点还给触发按钮；**shadcn（Radix Dialog）用外部按钮控制 `open` 时焦点掉到 `body`**。单独验证：把触发按钮包进 `DialogTrigger asChild` 后，Esc 关闭焦点回到 `button#open`——Radix 靠 `DialogTrigger` 记住触发器。用外部状态控制 open 时，需要自己加 `Dialog.Trigger` 或 `onCloseAutoFocus`。
- **焦点陷阱**：MUI / Mantine / Chakra / shadcn 连续 Tab 12 次焦点始终在 dialog 内；**antd 第 4 次 Tab 落到 `body`**。这个结果不能判 antd 缺陷：它的 `useLockFocus` 先用 `isVisible()`（依赖布局）筛可聚焦元素，jsdom 没有布局，筛出的列表为空，Tab 模拟便不受控。需要真实浏览器复核。
- **Select**：
  - antd 的触发器是 `input[role="combobox"]`，**ArrowDown 不展开，Enter/Space 才展开**（`@rc-component/select` 的 `onInternalKeyDown` 只处理 Enter/Space）——这是它和常见 ARIA combobox 预期不同的地方。
  - MUI 触发器是 `div[role="combobox"]`，Mantine 是 `input[role="combobox"]`，Chakra 是 `button[role="combobox"]`，shadcn 是 `button[role="combobox"]`（`aria-haspopup` 为 null，展开后 listbox 有 2 个 `role="option"`）。四库按 ArrowDown 都展开，选项数为 2。

## 9. 主题定制

改主色（primary）和圆角，五个库的入口（前四段都在 lab 的 `src/theme.tsx` 里，过了 strict 类型检查）：

```tsx
// antd/src/theme.tsx
<ConfigProvider theme={{ token: { colorPrimary: '#2f6feb', borderRadius: 8 } }}>{children}</ConfigProvider>

// mui/src/theme.tsx
const theme = createTheme({ palette: { primary: { main: '#2f6feb' } }, shape: { borderRadius: 8 } })
<ThemeProvider theme={theme}>{children}</ThemeProvider>

// mantine/src/theme.tsx（注意是 defaultRadius，写 radius 会被 TS 拒绝）
<MantineProvider theme={{ primaryColor: 'blue', defaultRadius: 'md' }}>{children}</MantineProvider>

// chakra/src/theme.tsx
const system = createSystem(defaultConfig, {
  theme: { tokens: { colors: { primary: { value: '#2f6feb' } } } },
})
<ChakraProvider value={system}>{children}</ChakraProvider>
```

```css
/* shadcn：index.css 的 :root */
:root { --primary: oklch(0.55 0.2 260); --radius: 0.5rem; }
```

- **antd / MUI / Chakra** 的主题对象是 JS 值，运行时计算（MUI 的 `sx` 与 Chakra 的 `css` 还能写响应式对象，代价是每个样式对象都要运行时序列化）。
- **Mantine** 主题也是对象，但最终落到 CSS 变量 + 预生成类上。
- **shadcn** 主题就是几个 CSS 变量：改一行 `:root` 全站生效，Tailwind 4 的 `@theme inline` 把变量映射成 `bg-primary` 这样的类名。暗色模式同理是 `.dark` 下覆盖变量。

## 10. SSR 兼容

用 `react-dom/server` 的 `renderToString` 渲染同一个 App（Dialog 初始打开），`NODE_ENV=production`：

```
库        HTML 字节数  <style> 标签  内联样式字节  dialog 内容进 HTML
antd         2153        0          0     false
mui         25075       26      21163     false
mantine      4471        2        819     false
chakra      71974       26      65865     true
shadcn       2172        0          0     false
```

- **MUI（21.2 kB）与 Chakra（65.9 kB）的内联 `<style>`** 是 Emotion 在渲染时把样式塞进 HTML 的结果。服务端直出时这些标签跟在组件后面（不是 `<head>`），需要 `extractCritical` / `extractStyle` 之类的收集步骤整理，否则会闪样式或重复。
- **Chakra 的 HTML 71.9 kB、dialog 内容进 HTML**：`Dialog.Root open` 时 Ark UI 在 SSR 阶段直接把内容渲染进 HTML（还带上 65.9 kB 样式），加上 `defaultSystem` 的 tokens。antd / MUI / Mantine / shadcn 的 Dialog 都走 Portal，SSR 阶段不输出内容（`dialog 内容进 HTML = false`）。
- **antd 是 0 个 `<style>`**：它的 CSS-in-JS 用 `useInsertionEffect` 在客户端插入样式，SSR HTML 只有 class 名。服务端直出的页面在 JS 到达前没有样式；antd 的 SSR 方案需要额外的样式抽取（`createCache` + `extractStyle` 一类）。
- **Mantine 的 2 个 `<style>` / 819 B** 是它自己的全局样式（`data-mantine-styles`），真正的组件 CSS 在独立文件 `styles.css` 里（262 kB / 38.5 gzip），SSR 页面要自己 `<link>`。
- **shadcn 0 个内联样式**：CSS 在构建产物 `index-*.css`（12.5 kB raw / 3.3 kB gzip）里，SSR 只要把这份 CSS 链接进 HTML。
- **五库都能直接 `renderToString` 不报错**；antd 会打一条 Portal 警告（「Portal only work in client side」），内容不输出。

## 11. 什么时候选哪个

| 场景 | 推荐 | 理由（用这次的数据） |
| --- | --- | --- |
| 国内后台管理、表格/表单密集、要快 | **Ant Design** | 组件覆盖最全；代价是包体 267.5 kB gzip、依赖 +74 MB，内网后台不敏感 |
| 品牌站 / 营销页 / 高度定制视觉 | **shadcn/ui + Tailwind** | 合计 111.2 kB gzip、CSS 只 3.3 kB；组件源码在自己手里，改样式不用和库 API 搏斗 |
| 想要 Material 风格、团队熟悉 Google 生态 | **MUI** | 131.4 kB gzip，组件质量稳定，Emotion 主题体系成熟 |
| 既要开箱即用又要轻 | **Mantine** | 依赖最轻（+20 包 / +14.7 MB）、写法最短（33 行），React 19 原生 |
| 想用无头组件自己搭设计系统 | **Chakra v3（Ark UI）** 或 **Radix 系** | Chakra 提供完整 token/recipes，但 API 组合展开多（77 行）、SSR 内联样式大（65.9 kB）；Radix 更轻但要自己写样式（这次 shadcn 是证明） |
| 快速原型 / 内部工具 | **antd 或 Mantine** | 写法最省，不用自己拼 Select/Dialog 的键盘与焦点逻辑 |

一个务实的组合判断：**「无头底层 + 自己的设计系统」选 Radix（shadcn 模式）；「完整设计体系 + 低维护成本」选 antd / MUI / Mantine；Chakra 适合喜欢组合式 API 与 Ark UI 的团队**。

## 12. 常见坑与总结

1. **shadcn 不是依赖**：组件源码复制进你的仓库，升级/修 bug 要自己拉 diff；好处是样式 100% 可控。用 shadcn 的 Select/Dialog 时，焦点还原依赖 `DialogTrigger`/`SelectTrigger` 这类 Radix Trigger；外部按钮控制 open 时焦点不会自动回按钮。
2. **CSS-in-JS 库的包体不能只看 JS**：antd / MUI / Chakra 的 CSS 是 0 个文件，但成本在 JS 与 SSR HTML 里（MUI 21.2 kB、Chakra 65.9 kB 内联样式）。
3. **SSR 要单独验证**：能 `renderToString` 不等于首屏有样式。Emotion 系需要收集样式；antd 需要抽取；Mantine/shadcn 要记得引用独立 CSS 文件。
4. **按需引入仍然重要**：`lucide-react` 一个图标带来 35.7 MB 安装体积；antd 的 `@ant-design/icons` 10.6 MB 同理。打包体积看 tree-shaking，安装体积看依赖闭包，两笔账都要算。
5. **Chakra v3 是破坏性升级**：`ChakraProvider` 必须传 `value={defaultSystem}`，组件变成 `X.Root`/`X.Content` 组合；从 v2 迁移要重写。
6. **antd Select 的键盘习惯不同**：Enter/Space 展开，ArrowDown 不展开；写键盘自动化测试时别按通用 combobox 预期写。
7. **jsdom 测无障碍有边界**：antd 的焦点锁依赖布局，jsdom 结果不可下结论；真实浏览器里再测一遍焦点陷阱与关闭动画。
8. **五库的默认无障碍都在线**：role=dialog + 可访问名称、焦点移入、Esc 关闭、Button Enter/Space 全部通过——不必为了无障碍专门换库，但连「焦点还原」这种细节要看用法。
9. **以 TypeScript 为准能提前挡掉一部分错误**：`ChakraProvider` 不传 `value`、Mantine 主题写成 `radius`（应为 `defaultRadius`）在 tsc 阶段就报错，不用等到运行时；但类型管不到行为细节（如 Radix 焦点还原依赖 `DialogTrigger`、antd Select 的键盘约定），这些还得实测。
10. **Tailwind 的 CSS 大小要看扫描范围**：v4 自动扫描未忽略的文件，`dist/` 不入 `.gitignore` 会把上次产物再扫一遍，这次实测 CSS 从 12.5 kB 涨到 28.1 kB。

**数字总结**：五套同组五组件（TypeScript strict）合计 gzip：shadcn 111.2 / MUI 131.4 / Mantine 159.6 / Chakra 168.4 / antd 267.5 kB（React 底噪 65.9 kB）；写法有效行数：Mantine 33 / antd 38 / MUI 46 / shadcn 46（另 105 行组件源码）/ Chakra 77；生产依赖增量：Mantine +20 包/+14.74 MB、shadcn +38/+39.21、antd +70/+74.40、MUI +82/+24.44、Chakra +153/+29.66；SSR 内联样式：antd 0、shadcn 0、Mantine 819 B、MUI 21,163 B、Chakra 65,865 B。

## 13. 参考

- [Ant Design 官方文档](https://ant.design/docs/react/introduce)
- [MUI 官方文档](https://mui.com/material-ui/getting-started/)
- [Mantine 官方文档](https://mantine.dev/getting-started/)
- [Chakra UI 官方文档](https://chakra-ui.com/docs/get-started/installation)
- [shadcn/ui 官方文档](https://ui.shadcn.com/docs)
- [Radix UI Dialog](https://www.radix-ui.com/primitives/docs/components/dialog)
- [Radix UI Select](https://www.radix-ui.com/primitives/docs/components/select)
- [Tailwind CSS v4 文档](https://tailwindcss.com/docs)
- 本站：[React 入门 01：React 生态全景](/2026/12/react-basics-01/)
- 本站：[React 入门 05：常用 Hook 与自定义 Hook](/2026/12/react-basics-05/)
- 本站：[Zod 入门到进阶](/2026/10/zod-intro/)
- 实验代码与原始输出：[labs/ui-libs](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/ui-libs)
