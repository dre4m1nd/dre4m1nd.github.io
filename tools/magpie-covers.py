# tools/magpie-covers.py
# 用 Magpie 的 image MCP（tools/magpie_mcp.py）生成博客封面
#
# 只负责「没有官方 logo 可用」的文章（算法、AI 笔记、项目拆解、默认封面）；
# 框架/工具类文章的封面走 tools/make-covers.py（白底 + 官方 logo，沿用品牌色）。
#
# 配色/画风：5 维模板（type=conceptual, palette∈PALETTES, rendering=flat-vector, text=none, mood=balanced），
# 色值集中在 PALETTES，按 slug 选（PALETTE_BY_SLUG），单篇 prompt 不点名颜色。
# 构图：图标链（2~3 枚简笔图标 + 一条连线 + 在途圆点），居中偏左，四周留白 40~60%。
# 生成后压到 900x675（4:3）quality 85。
# 落盘目录：文章封面 source/img/<年>/<月>/，站点级图片 source/img/common/
# （按「哪篇文章引用了这张封面」自动定位，见 tools/imgpaths.py；文章还没写
#   frontmatter 时加 --dir <目录>）
#
# 生成模型：默认 workbuddy-ai/hy-image-3.5（2026-11 实测：loomy/* 全 406、openrouter/* 全 402，
# workbuddy 两条通道可用），可用 --model 覆盖；不使用腾讯系模型（OpenRouter 系列区域受限不可用）。
#
# 用法：
#   python tools/magpie-covers.py                  # 全部
#   python tools/magpie-covers.py --only cover-kmp # 指定几张
#   python tools/magpie-covers.py --only <key> --dir source/img/2026/12
#   python tools/magpie-covers.py --dry-run        # 只试第一张

import os
import sys
import time

from PIL import Image, ImageDraw, ImageFont

from imgpaths import cover_dir
from magpie_mcp import MagpieImage, DEFAULT_MODEL

# 封面尺寸：按文章页 header 的实际显示比例定，不是随便的 4:3。
# 实测（1280~1920 视口）：header 宽度撑满、高度固定 500px，
# 可见区域比例在 2.54 ~ 3.82 之间；4:3 的图会被 object-fit:cover 裁掉上下约一半。
# 取 21:9（2.33）折中：既接近桌面端实际比例，移动端（竖屏）也不至于裁掉太多。
OUT_W, OUT_H = 1470, 630   # 21:9
QUALITY = 85
# 提示词体系融合 jimliu/baoyu-skills@baoyu-cover-image（5 维：type / palette / rendering / text / mood）。
# 取 conceptual + flat-vector + text none + balanced——其 compatibility.md 里这三项与 rendering 组合全是 ✓✓。
# 三套调色板取自其 palettes/，共同点：浅底，保证本地深色叠字永远可读（深底配色不纳入）。
PALETTES = {
    'cool': {'bg': '#F8F9FA', 'primary': '#2563EB', 'secondary': '#1E3A5F',
             'tertiary': '#06B6D4', 'accent': '#F59E0B', 'light': '#BFDBFE'},
    'vivid': {'bg': '#EFF6FF', 'primary': '#3B82F6', 'secondary': '#EF4444',
              'tertiary': '#22C55E', 'accent': '#FB923C', 'light': '#FACC15'},
    'mono': {'bg': '#FAFAFA', 'primary': '#1F1F1F', 'secondary': '#374151',
             'tertiary': '#000000', 'accent': '#425AEF', 'light': '#9CA3AF'},
}
DEFAULT_PALETTE = 'cool'

# 按文章主题分组选色，避免 40 张全同一种蓝；新增文章不列这里就走 cool
PALETTE_BY_SLUG = {
    'java-structured-concurrency': 'mono',
    'concurrenthashmap': 'mono',
    'threadpool-executor': 'mono',
    'mcp-auth': 'cool',
    'mcp-push-notifications': 'cool',
    'rabbitmq-intro': 'cool',
    'hikaricp-pool-exhaustion': 'cool',

    'agents-going-async': 'vivid',
    'super-agent-designs': 'vivid',
    'design-patterns-creational': 'vivid',
    'design-patterns-behavioral': 'vivid',
    'claude-docs-chaos-loop': 'vivid',
    'agent-tool-idempotency': 'vivid',
    'agent-memory-components': 'vivid',
    'agent-state-machines': 'vivid',
    'cover-binary': 'mono',
    'cover-kmp': 'mono',
    'cover-quicksort': 'mono',
    'cover-cipherlens': 'mono',
    'cover-code-review': 'mono',
    'mysql-isolation-levels': 'mono',
    'mysql-index-invalidation': 'mono',
    'git-rebase-vs-merge': 'mono',
    'ai-critical-thinking': 'mono',
}

# 21:9 横构图：文章页 header 是超宽条，竖构图裁成 21:9 会只剩中间一条。
# 所以 prompt 里要同时锁「21:9 wide banner」和「图标横向排开」，不能只靠后处理裁切。
STYLE_TMPL = ('flat vector conceptual cover illustration, wide 21:9 horizontal banner, '
              'clean light background %(bg)s, '
              'generous clean whitespace around the subject, '
              'one dominant focal icon with one or two supporting icons, '
              'the icons laid out in a single horizontal row from left to right, '
              'joined by one clean horizontal line with a small accent dot travelling along it, '
              'the whole composition wide and low, nothing stacked vertically, '
              'centered horizontally in the frame, '
              'main shapes in %(primary)s, %(secondary)s and %(tertiary)s, '
              'the travelling dot and small accents in %(accent)s, pale supporting shapes in %(light)s, '
              'a few thin light blueprint grid lines in two opposite corners, '
              'every line and shape ends inside the frame, nothing runs off the edge, '
              'uniform stroke weight, closed shapes with rounded line endings, solid flat fills, '
              'no gradients, no shadows, no texture, no perspective, no 3d render, no isometric view, '
              'no realistic humans, no photographic detail, no neon glow, no glowing wireframe, no rockets, '
              'no text, no letters, no numbers, no hex codes, no labels, no watermark, no signature')


def style_for(slug):
    """按 slug 取调色板，拼出该篇的完整风格串"""
    return STYLE_TMPL % PALETTES[PALETTE_BY_SLUG.get(slug, DEFAULT_PALETTE)]

# ── 图内短标签（可选；本地渲染，英文/中文都不会错字）──
# 只放 1 条、尽量短（英文单词或 2~4 个汉字），位置在左上角，和 logo 封面的分类 chip 呼应。
LABELS = {
    'pi-agent-loop': 'AGENT',
    'pi-model-layer': 'MODEL',
    'pi-tool-pipeline': 'TOOLS',
    'pi-message-system': 'MESSAGE',
    'pi-context-engineering': 'CONTEXT',
    'pi-session-tree': 'SESSION',
    'pi-extension-events': 'EVENTS',
    'pi-tui-rendering': 'RENDER',
    'pi-policy-gate': 'POLICY',
    'spring-filter-interceptor': 'FILTER',
    'mcp-auth': 'AUTH',
    'mcp-push-notifications': 'PUSH',
    'rabbitmq-intro': 'QUEUE',
    'java-structured-concurrency': 'CONCUR',
    'concurrenthashmap': 'CONCURRENT',
    'threadpool-executor': 'THREADPOOL',
    'hikaricp-pool-exhaustion': 'POOL',
    'json-family-protocols': 'JSON',
    'agent-memory-components': 'MEMORY',
    'agent-state-machines': 'STATE',
    'ai-critical-thinking': 'READ',
    'cover-code-review': 'REVIEW',
    'super-agent-designs': 'AGENT',
    'agents-going-async': 'ASYNC',
    'design-patterns-creational': 'CREATE',
    'design-patterns-behavioral': 'BEHAVE',
    'design-patterns-structural': 'STRUCT',
    'cover-binary': 'SEARCH',
    'cover-cipherlens': 'SECURITY',
    'cover-kmp': 'KMP',
    'cover-quicksort': 'SORT',
    'claude-docs-chaos-loop': 'CHAOS',
    'agent-session-concurrency': 'SESSION',
    'spring-transaction-propagation': 'TX',
    'mcp-transports': 'MCP',
    'mcp-server': 'SERVER',
    'virtual-threads': 'JAVA',
    'multi-agent-worktree': 'GIT',
    'spring-aop-proxy': 'AOP',
    'jvm-gc-g1-zgc': 'GC',
    'java-locks': 'LOCK',
    'node-event-loop': 'LOOP',
    'git-rebase-vs-merge': 'REBASE',
    'mysql-isolation-levels': 'MYSQL',
    'mcp-client': 'CLIENT',
    'agent-tool-idempotency': 'RETRY',
    'mysql-index-invalidation': 'INDEX',
    'redis-cache-pitfalls': 'CACHE',
    'mcp-reconnect': 'SESSION',
    'seckill-design': 'SECKILL',
    'k6-load-test': 'K6',
    'redis-persist': 'PERSIST',
    'redis-memory': 'MEMORY',
    'kafka-vs-rabbitmq': 'BROKER',
}

# ── 底部小标题（TEXTS 里的 key = PROMPTS 里的 key）──
TEXTS = {
    'pi-agent-loop':         'Agent 循环',
    'pi-model-layer':        '模型调用层',
    'pi-tool-pipeline':      '工具管道',
    'pi-message-system':     '消息系统',
    'pi-context-engineering':     '上下文工程',
    'agent-memory-components':     'Agent 记忆',
    'pi-session-tree':     '会话管理',
    'pi-extension-events':     '扩展与事件',
    'pi-tui-rendering':     '终端渲染',
    'pi-policy-gate':     '权限闸门',
    'spring-filter-interceptor':     '过滤器与拦截器',
    'json-family-protocols':     'JSON 家族辨析',
    'agent-state-machines':     'Agent 状态机',
    'ai-critical-thinking':     '批判性思考',
    'cover-code-review':     '代码审查',
    'super-agent-designs':     'Super Agent',
    'agents-going-async':     '异步编排',
    'design-patterns-creational':     '创建型模式',
    'design-patterns-behavioral':     '行为型模式',
    'design-patterns-structural':     '结构型模式',
    'cover-binary':     '二分查找',
    'cover-cipherlens':     '项目拆解',
    'cover-kmp':     'KMP 算法',
    'cover-quicksort':     '快速排序',
    'claude-docs-chaos-loop':     '混沌循环',
    'agent-session-concurrency':     '会话并发',
    'spring-transaction-propagation':     '事务传播',
    'mcp-transports':     'MCP 传输层',
    'mcp-server':     'MCP 服务端',
    'virtual-threads':     '虚拟线程',
    'multi-agent-worktree':     '多 Agent 工作区',
    'spring-aop-proxy':     'AOP 代理边界',
    'jvm-gc-g1-zgc':     'GC 停顿对比',
    'java-locks':     '并发锁实测',
    'node-event-loop':     '事件循环',
    'git-rebase-vs-merge':     '分支整合',
    'mysql-isolation-levels':     '事务隔离',
    'mcp-client':     'MCP 客户端',
    'agent-tool-idempotency':     '工具幂等',
    'mysql-index-invalidation':     '索引失效',
    'mcp-reconnect':     'MCP 会话',
    'mcp-auth':     '授权链路',
    'mcp-push-notifications':     '服务端推送',
    'rabbitmq-intro':     '消息队列',
    'java-structured-concurrency':     '结构化并发',
    'concurrenthashmap':     '并发容器',
    'threadpool-executor':     '线程池',
    'hikaricp-pool-exhaustion':     '连接池',
    'redis-cache-pitfalls':     '缓存四坑',
    'seckill-design':     '秒杀方案',
    'k6-load-test':     'k6 压测',
    'redis-persist':     '持久化',
    'redis-memory':     '内存淘汰',
    'kafka-vs-rabbitmq': '消息模型',
}

# 单篇场景：只写图标和关系，配色/画风/构图由 style_for() 拼上
SCENES = {
    'java-structured-concurrency':    'two parallel sets of gear shapes facing each other, a bolt of light travelling from the left set to the right set across a gap, one small bridge shape linking them, api migration concept, ',
    'mcp-auth':    'a shield shape with a keyhole, a key sliding into it from the left, three small checkmarks stacked behind the shield and a broken lock shape falling away to the side, authorization chain concept, ',
    'mcp-push-notifications':    'a megaphone icon on the left broadcasting three curved signal arcs toward three small square receivers on the right, one receiver lit up and two dim, server push concept, ',
    'rabbitmq-intro':    'a mailbox icon on the left feeding a small sorting gate in the middle, three mailbox trays on the right each receiving a different shape, message routing concept, ',
    'hikaricp-pool-exhaustion':    'a row of five identical water taps, four of them running into a funnel while the fifth stands dry with a small clock beside it, pool exhaustion concept, ',
    'threadpool-executor':    'exactly five identical workbenches in a single row, two of them occupied by a standing worker figure and three left completely empty, a tall rail of small stacked tickets piling up beside the three empty benches, one arched gate with a lever at the far right end, worker pool admission concept, ',
    'concurrenthashmap':    'a long shelf of small wooden boxes in a row, three of them with a small padlock hanging on the lid, one hand carrying a single box past the open ones, a small three-position dial mounted at the left end of the shelf, concurrent bucket locking concept, ',

    'pi-agent-loop':    'a gear, a circular arrow and a second gear in a chain that comes back to the first gear, one accent dot travelling around the loop, agent loop concept, ',
    'pi-model-layer':    'a code window and two differently shaped document cards above it, all feeding into one single card below, model abstraction concept, ',
    'pi-tool-pipeline':    'a code window, a wrench and a checklist card in a left-to-right chain, joined by one clean line with a small accent dot travelling along it, tool call pipeline concept, ',
    'pi-message-system':    'two speech bubble icons facing each other, three small dots travelling along a line between them, message passing concept, ',
    'pi-context-engineering':    'five document cards stacked at the top and a funnel shape below them narrowing into one small summary card, context compression concept, ',
    'pi-session-tree':    'a single vertical line branching into three lines, each ending in a small card, dots dropping below the branch points, session branching concept, ',
    'pi-extension-events':    'one radio icon on the left, three concentric arc lines reaching a row of three small cards on the right, event broadcast concept, ',
    'pi-tui-rendering':    'a keyboard icon, a monitor icon and three aligned text bars in one chain, render pipeline concept, ',
    'pi-policy-gate':    'three document cards queued before a padlock icon and one card passing through it onto a checkmark card, policy gate concept, ',
    'spring-filter-interceptor':    'a funnel with a mesh screen, small dots passing through it while two square cards bounce aside, filtering and interception concept, ',
    'json-family-protocols':    'five differently outlined cards stacked above one bracket shape, all merging into a single card below, protocol family concept, ',
    'agent-state-machines':    'three circles in a row on one line, a small dot between the first two and one lever icon tilting, state machine concept, ',
    'ai-critical-thinking':    'an open book icon, three question marks above it and one checkmark card below, judgement concept, ',
    'cover-code-review':    'a checklist card, a magnifier over one line and an accent stamp mark in one chain, review concept, ',
    'super-agent-designs':    'a gear, a compass arrow and a small rover shape in one chain, a dotted path curving between them, autonomous agent concept, ',
    'agents-going-async':    'a large screen icon and a small chip icon side by side, two parallel arrows between them pointing opposite ways, async coordination concept, ',
    'design-patterns-creational':    'three small parts feeding into one gear-driven press shape, one finished part coming out, creation pattern concept, ',
    'agent-memory-components':    'a chip icon, a stack of three cards and a filing drawer shape, one line linking them with a dot travelling back, memory read and write concept, ',
    'design-patterns-behavioral':    'three checkmark cards in a row linked by one line, a small dot stepping from card to card, behavioural pattern concept, ',
    'design-patterns-structural':    'a plug shape and a socket shape joined by an adapter block in the middle, one cable passing straight through unchanged, structural pattern concept, ',
    'cover-binary':    'a horizontal bar split into six segments, a magnifier over the middle segment and one segment lifted out, binary search concept, ',
    'cover-cipherlens':    'a plain card, a key icon and a scrambled dot card in one chain, encryption concept, ',
    'cover-kmp':    'a long bar of small segments under a magnifier, two matching segments highlighted with a line between them, pattern matching concept, ',
    'cover-quicksort':    'six short bars of different heights, one highlighted middle bar and two sorted groups either side, quicksort concept, ',
    'claude-docs-chaos-loop':    'a checklist card hit by a lightning shape, one cracked card and a loop arrow returning to the same checklist, stress test loop concept, ',
    'agent-session-concurrency':    'two arrows arriving at one narrow gate from opposite sides, one arrow passing and one waiting, single-file access concept, ',
    'spring-transaction-propagation':    'a balance scale icon, three cards on one pan and one coin dot on the other, commitment concept, ',
    'mcp-transports':    'a tube shape with one card entering at the left and the same card leaving at the right, one arrow bending back, transport concept, ',
    'mcp-server':    'a server rack shape with three tool icons on its shelves and one arrow pointing out to an open bracket, capability exposure concept, ',
    'virtual-threads':    'many small circles packed behind one narrow gate with two circles crossing it, few carriers many tasks concept, ',
    'multi-agent-worktree':    'two folder shapes side by side with one shared toolbox icon between them and two arrows crossing, separate workspaces sharing supplies concept, ',
    'spring-aop-proxy':    'a card, a mask shape in front of it and the same card coming out changed, proxy concept, ',
    'jvm-gc-g1-zgc':    'scattered small squares swept by a broom icon into one large bin and a second small bin, garbage collection concept, ',
    'java-locks':    'four padlock icons on one line with three dots waiting before them and one gap open, lock contention concept, ',
    'node-event-loop':    'a large circle with a dot on its rim, one arrow leaving into a spool and one arrow returning, event loop concept, ',
    'git-rebase-vs-merge':    'two rows of three cards each, one card lifted from the middle of the first row into the second and a branch line rejoining, history rewriting concept, ',
    'mysql-isolation-levels':    'a database cylinder icon with two padlocks beside it, one open and one closed, and two dots reaching toward it, isolation levels concept, ',
    'mcp-client':    'a switchboard panel icon with one cable running out to a small circle and one cable running back, client side concept, ',
    'agent-tool-idempotency':    'one card entering a gate twice while exactly one checkmark card comes out, idempotency concept, ',
    'mysql-index-invalidation':    'a neat row of five small outlined index cards with thin dark outlines and pale fills, one card pulled out and lying slightly below the row, one accent dot on a short line, stale index concept, ',
    'mcp-reconnect':    'two matching plug icons facing each other at the same height, a short broken dashed line between them ending in one accent dot, reconnect concept, ',
    'redis-cache-pitfalls':    'a tall filing cabinet icon on the left with three closed drawers, one small open tray icon on the right holding a single card, a thin line running between them and one accent dot sitting on the line, cache and database split concept, ',
    'seckill-design':    'three funnel shapes in a row from left to right, each narrower than the one before, small dots entering the left funnel and one dot emerging from the right, throttle and pipeline concept, ',
    'k6-load-test':    'a stopwatch icon on the left and three small gauge dials in a row to its right, all sharing one horizontal gauge line, load measurement concept, ',
    'redis-persist':    'a circular disk with a scratched crack in the middle, three small data blocks dropping off the edge, a thin vertical line in the center, crash and recovery concept, ',
    'redis-memory':    'a wooden funnel on the left spilling small pebbles into a wide shallow tray, a measuring cup with a marked level on the right, and a small drawer being pulled open underneath, memory limit and eviction concept, ',
    'kafka-vs-rabbitmq':    'a short conveyor belt on the left carrying three wooden boxes that a single hand lifts away one by one, and to its right a long paper tape held on two rollers being read simultaneously by three small machine heads, contrast of queue and log concept, ',
}

# 三个字典靠 key 对齐，插入新条目时极易漏配或覆盖（历史事故：覆盖掉已有条目）。
# 这里在导入时就报错，别等到生成出来才发现某张封面没有小标题。
_missing = {
    'LABELS': sorted(set(SCENES) - set(LABELS)),
    'TEXTS':  sorted(set(SCENES) - set(TEXTS)),
    'SCENES(多余)': sorted((set(LABELS) | set(TEXTS)) - set(SCENES)),
}
_bad = {k: v for k, v in _missing.items() if v}
if _bad:
    raise SystemExit('magpie-covers: LABELS/TEXTS/SCENES 三个字典的 key 不一致：%s' % _bad)

PROMPTS = {slug: scene + style_for(slug) for slug, scene in SCENES.items()}
CAPTION_FONT = 'C:/Windows/Fonts/msyhbd.ttc'
CAPTION_INK = (31, 45, 61)      # #1F2D3D
CAPTION_ACCENT = (66, 90, 239)  # #425AEF


def draw_caption(im, text):
    """底部居中叠一行小标题 + 上方一条短蓝线，和 logo 封面的版式呼应

    字体按「画布高度」定，不按宽度：21:9 的图宽度是 4:3 的 1.6 倍，
    按宽度算字号会让标题在扁画布上过大、压住插画。
    """
    size = max(22, int(im.height * 0.085))
    font = ImageFont.truetype(CAPTION_FONT, size)
    draw = ImageDraw.Draw(im)
    box = draw.textbbox((0, 0), text, font=font)
    tw = box[2] - box[0]
    # 用 box[3]（下缘）定位，不是 th（字高）。
    # 文章页 header 底部有波浪装饰会盖住最下方约 6%，所以留 9% 内边距。
    bottom_pad = int(im.height * 0.09)
    y = im.height - bottom_pad - box[3]
    x = (im.width - tw) / 2 - box[0]
    line_y = y + box[1] - int(im.height * 0.035)
    draw.rectangle([(im.width - 44) / 2, line_y, (im.width + 44) / 2, line_y + 3], fill=CAPTION_ACCENT)
    # 标题下面垫一块白底胶囊：生图的插画经常铺到底部中间（传送带、圆盘、管口），
    # 直接叠字会被压在图形上读不出来（kafka-vs-rabbitmq 和 redis-persist 都踩过）。
    # 样式与左上角 LABEL 的 chip 一致，视觉上是一对。
    pad_x, pad_y = int(size * 0.55), int(size * 0.22)
    draw.rounded_rectangle(
        [x + box[0] - pad_x, y + box[1] - pad_y, x + box[2] + pad_x, y + box[3] + pad_y],
        radius=int(size * 0.28), fill=(255, 255, 255), outline=(205, 214, 250), width=2)
    draw.text((x, y), text, font=font, fill=CAPTION_INK)
    return im


def draw_label(im, text):
    """左上角叠一个短标签（本地渲染），和 logo 封面左上角的分类 chip 呼应"""
    scale = im.width / 900
    font = ImageFont.truetype(CAPTION_FONT, max(18, int(23 * scale)))
    draw = ImageDraw.Draw(im)
    pad_x, pad_y = int(16 * scale), int(8 * scale)
    box = draw.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    x0, y0 = int(56 * scale), int(38 * scale)
    draw.rounded_rectangle(
        [x0, y0, x0 + tw + pad_x * 2, y0 + th + pad_y * 2],
        radius=int(5 * scale), fill=(255, 255, 255), outline=(205, 214, 250), width=max(1, int(scale)))
    draw.text((x0 + pad_x - box[0], y0 + pad_y - box[1]), text, font=font, fill=(66, 90, 239))
    return im


def postprocess(raw_path, out_path, text, label):
    """下载 → 中心裁成 OUT_W:OUT_H → 压到目标尺寸 → 叠小标题 → 落盘，
    返回 (尺寸, KB, 平均亮度, 内容留白比例)"""
    im = Image.open(raw_path).convert('RGB')
    # 模型常出方形/4:3 图，这里按目标比例中心裁切（prompt 已要求关键内容居中）
    w, h = im.size
    if w / h > OUT_W / OUT_H:
        new_w = round(h * OUT_W / OUT_H)
        x0 = (w - new_w) // 2
        im = im.crop((x0, 0, x0 + new_w, h))
    elif h / w > OUT_H / OUT_W:
        new_h = round(w * OUT_H / OUT_W)
        y0 = (h - new_h) // 2
        im = im.crop((0, y0, w, y0 + new_h))
    if im.width != OUT_W:
        im = im.resize((OUT_W, round(im.height * OUT_W / im.width)), Image.LANCZOS)

    # 指标先在插画本体上量（小标题是本地叠的，不算内容留白）
    grey = im.convert('L')
    mean = sum(grey.getdata()) / (grey.width * grey.height)
    box = grey.point(lambda v: 255 if v < 235 else 0).getbbox()
    margin = min(box[0], box[1], im.width - box[2], im.height - box[3]) / min(im.width, im.height) if box else 1.0

    if label:
        im = draw_label(im, label)
    if text:
        im = draw_caption(im, text)
    im.save(out_path, 'JPEG', quality=QUALITY, optimize=True, progressive=True)
    return im.size, os.path.getsize(out_path) // 1024, mean, margin


def main():
    args = sys.argv[1:]
    only = args[args.index('--only') + 1].split(',') if '--only' in args else None
    dry = '--dry-run' in args
    model = args[args.index('--model') + 1] if '--model' in args else DEFAULT_MODEL

    targets = [k for k in PROMPTS if not only or k in only]
    if dry:
        targets = targets[:1]

    dir_arg = args[args.index('--dir') + 1] if '--dir' in args else ''

    ok = fail = 0

    with MagpieImage() as magpie:
        for slug in targets:
            out_dir = dir_arg or cover_dir(slug)
            os.makedirs(out_dir, exist_ok=True)
            dest = os.path.join(out_dir, slug + '.jpg')
            tmp = os.path.join(out_dir, slug + '.raw.png')
            try:
                magpie.generate(PROMPTS[slug], tmp, model=model)
                size, kb, mean, margin = postprocess(tmp, dest, TEXTS.get(slug, ''), LABELS.get(slug, ''))
                ok += 1
                warn = []
                if mean < 150:
                    warn.append('底色偏暗(亮度%.0f)' % mean)
                if margin > 0.35:
                    warn.append('主体偏小(留白%.0f%%)' % (margin * 100))
                print('OK   %-30s %s %3dKB 亮度%.0f 留白%.0f%%%s%s%s' % (
                    dest.replace('\\', '/'), size, kb, mean, margin * 100,
                    ('  [注意] ' + '、'.join(warn) + '，改 prompt 重跑该张') if warn else '',
                    ('  小标题: ' + TEXTS.get(slug, '')) if TEXTS.get(slug) else '',
                    ('  标签: ' + LABELS.get(slug, '')) if LABELS.get(slug) else ''))
            except Exception as e:
                fail += 1
                import traceback
                traceback.print_exc()
                print('FAIL', slug, str(e)[:200])
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)
            time.sleep(0.4)

    print('\n完成：%d 成功 / %d 失败' % (ok, fail))
    print('下一步：目测检查后 npx hexo clean && npx hexo generate，再 git 提交发布')


if __name__ == '__main__':
    main()
