// workflows/blog-write.js
// pi 博客写作工作流 —— 调研 → 【大纲人工确认】 → 起草 → 配图 → 审查 → 修订发布
//
// ⛔ 硬性规则：所有文章在开始写作前，大纲必须经人类确认（阶段 1.5）。
//    没有确认就不得进入起草阶段。这一步不能跳过、不能自行放行。
//
// 用法 A（从零调研）：
//   subagent({ workflow: "./.pi/workflows/blog-write.js", args: {
//     topic: "Hono 入门到进阶", slug: "hono-intro"
//   } })
//
// 用法 B（已有原文，直接写）：
//   subagent({ workflow: "./.pi/workflows/blog-write.js", args: {
//     topic: "Agent 状态机", slug: "agent-state-machines", source: "<原文全文>"
//   } })
//
// args:
//   topic    必填，文章主题
//   slug     可选，文件名/URL slug，默认 new-post
//   category 可选，分类，默认 "技术"
//   tags     可选，标签数组
//   source   可选，原文全文（给了就跳过调研，直接起草）
//   repo     可选，博客仓库路径，默认 D:/notes/blog-hexo（Windows 原生路径，别写 /d/...）
//
// 规则来自实际踩坑（封面两路、分类路径同步、构建验证），细节见 .pi/skills/hexo-anzhiyu-post/SKILL.md

const topic = args.topic || "未命名主题";
const slug = args.slug || "new-post";
// 默认分类必须是五类之一（技术/笔记/架构/概念/实践）。写「工程实践」这类词会生成 /categories/工程实践/ 这种不在 category_map 里的野分类页
const category = args.category || "技术";
const tags = (args.tags || []).join(", ");
const source = args.source || "";
const repo = args.repo || "D:/notes/blog-hexo";

// ── 文章结构规则：按文章类型分开，不能一刀切 ──
// ① 介绍框架/工具/库 → 三段式
// ② 根据别人的笔记/文章写 → 以原文为准，按原文结构提炼转述，不套三段式
const STRUCTURE_RULE = source
  ? [
      "根据别人的笔记/文章写（本任务给了原文）：以原文为准，按原文的结构、论点和逻辑提炼转述；",
      "可以补必要的背景和术语解释，但不得编造原文没有的结论，也不要套「框架介绍」的三段式模板。"
    ].join("")
  : [
      "介绍框架/工具/库时用三段式：先写「基础与进阶用法」（基础→进阶，从一个能跑的最小示例逐步加功能，每步可单独跑），",
      "再写「这个框架的优势」，最后写「实现这些优势的原理」。不要一上来就堆术语或对比表。"
    ].join("");

// ── 代码注释规则：注释写在被说明代码的上一行，禁止行尾注释；draft 与 review 共用 ──
const CODE_COMMENT_RULE =
  "代码块一律带语言标记；引用的代码要给关键行加注释，注释写在被说明代码的上一行（如 `// 作用：…`），不要写成行尾注释。";

// ── 本仓库的硬规则（都是实际踩过的坑，细节见 .pi/skills/hexo-anzhiyu-post/SKILL.md）──
const RULES = [
  "分类与标签标准（写文章前先判定，frontmatter 必须遵守）：",
  "  分类与专栏是两个维度，分开管理，不得混用：",
  "  【分类】= 内容类型，单选五选一，互斥；按文章主要篇幅判归属：",
  "    技术 = 主体在「做」：实现、代码、源码拆解、工程结论（如 Pi 源码解读、设计模式）；",
  "    笔记 = 读后思考、方法论、趋势观察（如 Agent 记忆、批判性思考）；",
  "    架构 = 系统/Agent 的架构思路、模式与设计取舍（如状态机、异步编排、Super Agent）；",
  "    概念 = 概念辨析、知识体系梳理（如 JSON 家族辨析）；",
  "    实践 = 框架/工具的使用落地与工程实践（如 FastAPI、代码审查）。",
  "  【专栏】= 系列维度，承载在标签上，不设为分类：专栏文章必须加两个标签——",
    "    系列名（标签页由 Hexo 自动生成并聚合该系列文章）；新专栏系列在 _config.anzhiyu.yml 的 menu「专栏」下拉加一条（指向 /tags/<系列名>/），并在 source/columns/index.md 登记一句；",
    "    专栏文章的分类仍按上述类型维度判定。",
  "  标签 = 文章实际讲的那个技术名词（框架、库、协议、语言机制、组件），正文里怎么叫就怎么打：Spring AOP、JVM GC、git worktree、MCP、虚拟线程；",
  "    每篇 1-2 个，只讲一件事就只打一个；不打类型词（工程实践、笔记、项目拆解），也不打比文章主题大一级的伞名（讲事件循环就打「事件循环」，不是「Node.js」）；分类名（技术/笔记/架构/概念/实践）不得作为标签；",
  "    专栏文章 3-4 个 = 「专栏」+ 系列名 + 具体技术标签 1-2 个，首标签固定为「专栏」。",
  "  新增分类必须同时改两处：",
  "    _config.yml 的 category_map（技术→tech、笔记→notes、架构→architecture、概念→concepts、实践→practice）",
  "    _config.anzhiyu.yml 的 home_top.category[].path（必须写映射后的英文路径，写中文就 404；",
  "    主题分类卡只支持 blue/red/green 三色 class，多卡循环复用）",
  "frontmatter 的 date 一律写真实时刻 `YYYY-MM-DD HH:MM:SS`（如 2026-11-04 18:38:54），不要只写日期、也不要写死 12:00：",
  "  首页/归档/atom 全按 date 降序排，只写日期或写死 12:00 会让同一天多篇的顺序由文件遍历决定、不可预测。",
  "  （URL 里的年月来自文件夹，不是 date，时区不影响 URL —— 别再写「UTC 会算成前一天」那套。）",
  "不碰 themes/：样式只进 source/css/custom.css，主题配置只进 _config.anzhiyu.yml。",
  "图片跟文章走：封面放 source/img/<年>/<月>/（frontmatter cover 写 /img/<年>/<月>/<slug>.jpg），",
  "  站点级图片（默认封面、banner）在 source/img/common/。",
  CODE_COMMENT_RULE,
  "摘要：正文最开头（frontmatter 之后、第一个 ## 之前）用 markdown 引用块 `> ` 写一段摘要，不要写「## 摘要」标题；",
  "  多段之间用单独一行 `>` 分隔。摘要不复述 frontmatter 的 description，要写这篇文章的核心结论。",
  "结尾章节统一「重点总结」+「参考」。",
  STRUCTURE_RULE,
  "标题自动编号：发布前跑 `python tools/number-headings.py <文章路径>` 给 ##（1.）/###（1.1）加序号（脚本幂等，改了标题重跑不会重复加号）；不要手写序号。",
  "发布前一律跑 `python tools/prepublish.py`（frontmatter + 分类一致性 + 构建 + 死链，四合一）；它返回 0 才算能提交。不要手写那几步，规则改动只改这个脚本。",
  "自己提出的名词/译名（不是原文术语）要在正文里就地标注，写成「术语（注：含义）」或「术语（英文原词）」；不要只在开头写一句免责声明。原文里的术语保持原词，不要乱改名。"
].join("\n");

// ── 阶段 1：调研（有原文就跳过，直接当资料）──
let researchOutput;
if (source) {
  researchOutput = "【已提供原文，跳过调研，直接以原文为资料】\n\n" + source;
} else {
  const research = await runs.run("research", {
    label: "阶段1 调研：事实+大纲",
    agent: "scout",
    task: [
      "调研主题「" + topic + "」。",
      "收集：准确的事实、版本号、API 细节、最佳实践、常见坑。",
      "给出文章大纲（h2/h3），每个小节标注要讲什么。",
      "不要编造，不确定的地方标出来。"
    ].join("\n")
  });
  researchOutput = research.output;
}

// ── 阶段 1.5：大纲人工确认 —— 强制 human-in-the-loop，不可跳过 ──
// 为什么必须有这一步：大纲决定了整篇文章的骨架，写歪了后面 5 个阶段全白做。
// 起草阶段一次 write 写完整篇（几万字），改起来比改大纲贵一个数量级。
const OUTLINE_GATE = [
  "⛔ 硬性前置：大纲必须由人类确认后才能进入起草阶段。",
  "",
  "拿到大纲后，用 ask 工具把大纲完整贴给用户，问一句「这份大纲可以吗？要改哪里？」。",
  "必须等到用户明确回复「可以 / ok / 开始写」才能继续；用户提出修改就改完再确认一次。",
  "禁止自行判断「大纲已经很好了」就跳过确认。",
  "用户没回复时停下来等，不要往下写文章。"
].join("\n");

const outline = await runs.run("outline", {
  label: "阶段1.5 大纲：等人类确认",
  agent: "worker",
  task: [
    "为「" + topic + "」这篇文章整理一份大纲，交给用户确认。",
    "",
    OUTLINE_GATE,
    "",
    "大纲格式（简洁，一屏能看完）：",
    "- 一句话说明这篇文章要回答什么问题、给谁看",
    "- h2 / h3 列表，每个小节后面用一句话写「这节讲什么、给什么数字/结论」",
    "- 标出哪些小节需要跑实验拿数据（如果有）",
    "- 预计篇幅",
    "",
    "调研资料：",
    researchOutput,
    "",
    "用户确认后，把**最终确认的大纲原文**返回，不要返回别的。"
  ].join("\n"),
  toolBudget: { soft: 8, hard: 14 }
});

 // ── 阶段 2：起草 —— 一次 write 写完，不做增量 edit ──
const draft = await runs.run("draft", {
  label: "阶段2 起草：写文章",
  agent: "worker",
  task: [
    "在博客仓库 " + repo + " 写一篇关于「" + topic + "」的中文博客。",
    "",
    "⚠️ 硬性要求：",
    "- 用 write 工具**一次性写完整文件**。",
    "- 不要用 edit 一点点改——那样容易把 JSON 写坏、反复重试。",
    "- 文件写完后**立即返回路径就停**，不要再打磨、不要反复 edit。",
    "",
    "路径：source/_posts/<年>/<月>/" + slug + ".md（按写作年月分文件夹，年/月用今天的日期）",
    "",
    "frontmatter 必填：",
    "- title: " + topic,
    "- date: <今天日期> <当前真实时刻 HH:MM:SS>（看系统时间，别写死 12:00；URL 年月取自文件夹，不受时区影响）",
    "- description: 一句话摘要",
    "- categories: 单个 " + category + "（只能是 技术 / 笔记 / 架构 / 概念 / 实践，判定标准见下方 RULES）",
    "- tags: " + (tags || "按主题补"),
    "- cover: /img/<年>/<月>/" + slug + ".jpg（和文章同目录；阶段 3 会真的生成这张图）",
    "",
    "⚠️ 本仓库规则（违反要重做）：",
    RULES,
    "",
    "正文风格：中文、h2/h3 分段、代码块、表格、易错点清单、参考链接。",
    "",
    "⛔ 必须严格按下面这份**已由人类确认的大纲**来写，不得自行增删章节或改变顺序。",
    "如果写作过程中发现大纲有问题，停下来报告，不要擅自改结构。",
    "",
    "已确认的大纲：",
    outline.output,
    "",
    "调研资料（补充事实用，结构以大纲为准）：",
    researchOutput,
    "",
    "写完返回：实际文件路径。"
  ].join("\n"),
  toolBudget: { soft: 24, hard: 40 }
});

// ── 阶段 3：配图 —— 框架/工具用 logo 合成封面，其余用混元生图（同主题配色）──
const cover = await runs.run("cover", {
  label: "阶段3 配图：封面图",
  agent: "worker",
  task: [
    "给文章 " + slug + "（" + repo + "）配封面图。先判断走哪条路：",
    "",
    "A. 文章讲的是某个框架/工具/库（有官方 logo）→ tools/make-covers.py 本地合成，不要用生图 API：",
    "  脚本: " + repo + "/tools/make-covers.py（PIL，logo 素材在 tools/logos/）",
    "  1. 先看 tools/make-covers.py 里的 COVERS 字典，判断这篇讲的是哪个框架/工具，能否复用已有 logo。",
    "  2. 在 COVERS 里加一条 <slug> 的配置：",
    "     dict(logo='<logo名>', name='<英文名>', color=<品牌色或 INK>, tag='<分类> · <技术栈>',",
    "          site='<官网域名>', sub='<一句中文副标题，<=20 字>')",
    "     配色：Express/Fastify/Prisma/Drizzle/Koa/Linux 用 INK（墨色 #1F2D3D）；",
    "     Hono #E36002、NestJS #E0234E、Zod #408AFF 用品牌色；对比/横评类文章用 logos=[...] 多 logo 横排。",
    "  3. logo 缺失时从 simple-icons 取：",
    "     https://raw.githubusercontent.com/simple-icons/simple-icons/develop/icons/<name>.svg",
    "     栅格化成 tools/logos/<name>.png（同色剪影，1024 宽，透明底）。",
    "  4. 跑 `python tools/make-covers.py --only <slug>` 生成 1470x630。脚本按「引用它的文章」自动落到 source/img/<年>/<月>/，文章还没写 frontmatter 时加 --dir 指定。",
    "",
    "B. 没有对应 logo（算法、AI 概念、项目拆解等）→ tools/magpie-covers.py 用 Magpie image MCP 生图（默认模型在 tools/magpie_mcp.py 的 DEFAULT_MODEL，可用 --model 覆盖；通道会额度耗尽/无权限，报 429/402/406 就换通道重试，不要死磕一个）：",
    "  1. 在 PROMPTS 里加一条 <slug> 的 prompt（英文，主题描述必须具体、不抽象），",
    "     **封面要画出可辨识的实物/场景（机器、装置、工具、棋盘、手、具体道具），不要节点+箭头/色块拼贴/散点网络这类抽象图**；",
    "     标杆是 design-patterns-creational 那张（机器 + 传送带 + 产物）。",
    "     可再加一条图内短标签（LABELS 字典，如 'CREATE'，≤12 字符，体现主题）；**文字一律脚本本地渲染，prompt 里仍写 no text**。",
    "     并在 TEXTS 里加一条小标题（如 '二分查找'）；小标题由脚本本地合成，不交给模型画，避免中文错字。",
    "  2. 跑 `python tools/magpie-covers.py --only <slug>`，脚本经 Magpie image MCP 生图、自动压到 1470x630、落盘到文章的年/月目录并打印亮度/留白。",
    "  3. 按脚本输出的硬指标自检，不合格就改 prompt 只重跑该张：",
    "     - 平均亮度 ≥ 150（画面干净明亮即可，不要求纯白底；低于会警告「底色偏暗」）",
    "     - **主体突出、四周留可见背景边**：prompt 里别写 `small subject centered with huge empty space / wide margins on all sides`（会把主体缩成中心一个小点、四周全白），也别写 `filling the frame`（会铺满贴边）；STYLE 已锁定折中表述，条目里不要再带盖过它的留白描述",
    "     - 留白 0% 先目测再定：脚本按「比 235 暗的像素外接框」算，暖色台面（桌面/码头/地面）本身偏暗会把外接框顶到边",
    "     - 无文字/字母/水印/乱码，无脏灰/泥泞底色，无 3D 写实",
    "     对症改词：底色不对 → `clean bright background, no full-image blue or purple wash`；",
    "     主体太小 → 去掉 `small subject` 类表述，换 `subject centered and prominent with a balanced margin`；铺满贴边 → 加 `plain light background with a clear band of background color around the subject`；",
    "     画风太实 → `flat vector illustration, no 3d, no photorealistic`；",
    "     冒出文字 → 明确 `no text, no letters, no numbers, no watermark`。",
    "",
    "配色：生图走贴合实际生活的自然配色（木质、金属、织物、食物等真实颜色），不要全图蓝紫单色调；logo 合成封面沿用品牌色 / INK。尺寸统一 1470x630（21:9）。",
    "最后把 frontmatter 的 cover 改成图片的实际路径（/img/<年>/<月>/<slug>.jpg），返回图片路径、尺寸、大小、自检结论。"
  ].join("\n"),
  toolBudget: { soft: 24, hard: 40 }
});

// ── 阶段 4：审查 —— 准确性/结构/代码 ──
const review = await runs.run("review", {
  label: "阶段4 审查：准确性+结构",
  agent: "reviewer",
  task: [
    "审查刚写的文章： " + repo + "/source/_posts/*/" + slug + ".md（按今天的年月找）。",
    "重点：",
    "1) 事实准确性（版本号、API、数字）",
    "2) 结构与排版（h2/h3、表格、代码块是否都带语言标记）",
    "3) 代码是否正确；代码注释是否写在被说明代码的上一行（不是行尾）",
    "4) 是否有易错点清单、参考链接，结尾是否「重点总结」+「参考」",
    "5) frontmatter：categories 只能是 技术/笔记/架构/概念/实践（单选，按 RULES 的判定标准）；date 带真实时刻；cover 指向的文件要真实存在",
    "6) 站内链接：必须是绝对路径 /<年>/<月>/<slug>/，且目标文章真实存在",
    "给具体修改点，附文件+行号。只报确实成立的问题。",
    "只读不改，输出一份修改清单即可。"
  ].join("\n"),
  toolBudget: { soft: 20, hard: 36 }
});

// ── 阶段 5：修订 + 构建 + 发布（一次 write 改完整文件，再 shell 收尾）──
const publish = await runs.run("publish", {
  label: "阶段5 修订+发布",
  agent: "worker",
  task: [
    "根据审查意见修订文章（" + repo + " 里 " + slug + " 那篇）。",
    "",
    "⚠️ 修订时用 write 整文件重写，不要用 edit 增量改。",
    "",
    "然后发布（每一步都要看结果，不能跳过）：",
    "0) python tools/number-headings.py <本篇文章的 .md 路径> —— 自动给 ## / ### 加 1./1.1 序号（幂等，重跑安全）",
    "1) python tools/prepublish.py —— 一次跑完 frontmatter 校验、分类一致性、hexo 构建、站内死链。",
    "   返回码非 0 就按输出改掉再重跑，不要跳过、不要只跑其中一项。",
    "   （只改了 frontmatter 想快查：加 --fast，跳过构建和死链）",
    "2) 本地起 server 目测（有截图能力就截图）：首页卡片封面、文章页标题区、右侧目录应清晰无雾化、封面不变形",
    "3) git add -A / commit / push origin main",
    "4) 等 CI：GitHub API 未认证会 403 限流，改看 badge ——",
    "   https://github.com/dre4m1nd/dre4m1nd.github.io/actions/workflows/pages.yml/badge.svg 出现 passing",
    "5) 线上抽查：文章 URL 返回 200；/img/<slug>.jpg 的字节数与本地一致（防 CDN 缓存旧图）",
    "返回：最终 URL + 每条验证的实际结果。",
    "",
    "审查意见：",
    review.output
  ].join("\n"),
  toolBudget: { soft: 30, hard: 50 }
});

return {
  outline: outline.output,
  research: researchOutput,
  draft: draft.output,
  cover: cover.output,
  review: review.output,
  publish: publish.output
};
