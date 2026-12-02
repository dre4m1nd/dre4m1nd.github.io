---
title: k6 压测零基础入门：用一个超卖压测把概念全部讲透
date: 2026-12-02 21:40:00
description: 从「安装 k6」到「读懂压测报告」的完整入门。不讲空话，每一步都对着真实输出讲：先用最小脚本跑通，再讲 VU 和执行器的区别、开环与闭环的本质差异、怎么读 http_req_duration 的 p95、怎么用 Counter 和 check 断言。最后用「1000 QPS 下防超卖是否成立」这个真实案例串起来——库存 1000 打到归零、库存 10 在 3000 QPS 下、200 用户池重复刷，每一组都验证「成功单数 = 库存消耗 = 去重用户数」。附带 k6 脚本的正确写法和三个必踩的坑。
categories:
  - 技术
tags:
  - k6
  - 压测
  - 性能测试
  - Redis
cover: /img/2026/12/k6-load-test.jpg
---

> k6 是压测工具里上手最快、也最该学的那一个：脚本用 JavaScript 写，能进 git；原生支持**开环**施压，测出来的是服务端真实上限；`thresholds` 可以直接让 CI 挂掉，把性能变成门禁。
>
> 这篇不讲理论，每一步都对着真实输出讲。最后用一个**真实案例**收尾——「1000 QPS 下防超卖是否成立」——把前面所有概念串起来。完整脚本在 [labs/seckill/load](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill/load)，k6 v0.54.0。

## 1. 先弄清楚压测在测什么

压测测的不是「能不能跑」，是**两个上限**：

| 维度 | 回答的问题 | 指标 |
| --- | --- | --- |
| **吞吐** | 一秒最多处理多少请求 | RPS |
| **延迟** | 请求要等多久 | p95 / p99 |

以及**正确性**：在压力下，业务逻辑有没有出错（比如超卖、丢单）。

**最容易犯的错**：拿固定线程数、每个线程发完等响应再发下一个（**闭环**）。这测出来的是「这 N 个线程能产生多少压力」，不是服务端上限——因为线程都被前一个慢响应占住了，后面压力根本没打满。

**开环**才是对的做法：按「每秒多少个请求」施压，不管服务端多慢，到达率由脚本控制。k6 的 `arrival-rate` 执行器就是干这个的。

## 2. 装 k6

Windows 从 [GitHub Releases](https://github.com/grafana/k6/releases) 下载 `k6-v0.54.0-windows-amd64.zip`，解压后把 `k6.exe` 所在目录加进 `PATH`。

验证：

```bash
k6 version
# k6.exe v0.54.0 (commit/baba871c8a, go1.23.1, windows/amd64)
```

Mac 用 `brew install k6`，Linux 用发行版的包管理器或官方二进制。

## 3. 第一个脚本：最小可用

新建 `hello.js`，四行就能跑：

```javascript
import http from 'k6/http';

export const options = {
  vus: 1, duration: '5s',   // 1 个虚拟用户，跑 5 秒
};

export default function () {
  http.get('http://127.0.0.1:8099/ping');
}
```

跑：

```bash
k6 run hello.js
```

输出里最关键的几行：

```
     checks.........................: 100.00%  ...
     ✓ http_req_duration..............: avg=154.03µs  med=0s  p(90)=516.59µs  p(95)=1ms
     http_req_failed................: 0.00%
     http_reqs......................: 302061  5030 RPS
     vus............................: 0  min=0  max=43
```

| 指标 | 含义 | 怎么看 |
| --- | --- | --- |
| `http_reqs` | 总请求数和每秒请求数 | **RPS 在这里**，是吞吐 |
| `http_req_duration` | 每次请求耗时 | **重点看 p(95)，不看 avg** |
| `http_req_failed` | 失败率 | 非 0 要排查 |
| `checks` | 断言通过率 | 业务正确性 |
| `vus` | 用到的虚拟用户数 | 见下一节 |

**为什么看 p95 不看 avg**：平均会被大量快请求稀释。一个服务 avg 20ms 但 p95 是 3 秒，意味着 5% 的用户卡 3 秒——这才是用户真正感受到的。

## 4. 两个核心概念：VU 和执行器

### 4.1. VU（虚拟用户）

VU 就是「一个在跑脚本的线程」。`vus: 10` 表示 10 个线程并发执行 `default` 函数。

**VU 数不是你想设多少就多少**——它是执行器为了达到目标而动态扩的。压测时 `vus` 那一栏显示的是**实际用到了几个**，不是配置值。

### 4.2. 执行器：决定压测方式

| 执行器 | 含义 | 适合 |
| --- | --- | --- |
| `constant-vus` | 固定 VU 数，跑固定时长 | 测「固定并发下的延迟」 |
| `ramping-vus` | VU 数从 A 渐变到 B | 找「多少并发开始崩」 |
| **`constant-arrival-rate`** | **固定每秒到达率** | **测吞吐上限（推荐）** |
| `ramping-arrival-rate` | 到达率从 A 渐变到 B | 找吞吐拐点 |

**`arrival-rate` 和 `vus` 的本质区别**：

- `constant-vus`：10 个 VU，每个发完等响应再发下一个 → **闭环**，测的是这 10 个能压出多少
- `constant-arrival-rate`：目标 1000/s，不管响应多慢都保持这个到达率 → **开环**，测的是服务端能扛多少

改成开环：

```javascript
export const options = {
  scenarios: {
    s: {
      executor: 'constant-arrival-rate',
      rate: 1000, timeUnit: '1s',   // 每秒 1000 个
      duration: '15s',
      preAllocatedVUs: 500,          // 预先准备 500 个 VU
      maxVUs: 5000,                  // 最多扩到 5000
    },
  },
};
```

**`preAllocatedVUs` 和 `maxVUs` 必须给足**。给不够，k6 会报 `dropped_iterations`——意思是「想发但没 VU 可用，请求被丢弃了」，这测出来的是**工具的瓶颈**，不是服务端的。

## 5. 自定义指标和断言

k6 自带的是 HTTP 层指标。业务指标要自己定义，用 `Counter`（累计）和 `Rate`（比例）：

```javascript
import { Counter, Rate } from 'k6/metrics';

const ok = new Counter('bought_ok');      // 累计成功数
const soldOut = new Counter('soldout_410');
const okRate = new Rate('ok_rate');       // 成功比例
```

在 `default` 里按状态累加：

```javascript
const r = http.post(`${BASE}/seckill?uid=${uid}`);
if (r.status === 200) ok.add(1);
else if (r.status === 410) soldOut.add(1);
```

**断言**用 `check`，把业务正确性变成可验证的：

```javascript
import { check } from 'k6';

check(r, {
  'status 是预期的四种之一': (x) => [200, 410, 429, 403].includes(x.status),
});
```

**`setup` 和 `teardown`** 用来做压测前后的准备工作：

```javascript
export function setup() {
  http.post(`${BASE}/reset?stock=1000`);   // 压测前重置库存
}

export function teardown() {
  console.log('服务端统计: ' + http.get(`${BASE}/stats`).body);  // 压测后拉服务端计数
}
```

`setup` 只跑一次，`teardown` 只在结束时跑一次——**重置状态**就靠它，否则两次压测之间状态会串。

## 6. 完整案例：1000 QPS 下防超卖是否成立

前面是概念，这里把它们用起来。案例来自真实秒杀项目，服务端是「令牌桶限流 + Lua 原子扣减 + 限购」，用 Jetty 起在 `:8099`。

要验证的是：**在 1000 QPS 下，库存卖完那一刻有没有超卖、有没有用户买到第 2 件**。

### 6.1. 完整脚本

```javascript
// load/oversell.js
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:8099';
const RATE = Number(__ENV.RATE || 1000);      // 每秒请求数，可用 -e 覆盖
const STOCK = Number(__ENV.STOCK || 1000);    // 库存

const okCount = new Counter('bought_ok');
const soldOut = new Counter('soldout_410');
const limited = new Counter('limited_429');
const overLimit = new Counter('overlimit_403');

export const options = {
  scenarios: {
    s: {
      executor: 'constant-arrival-rate',    // 开环
      rate: RATE, timeUnit: '1s',
      duration: '3s',
      preAllocatedVUs: 500,
      maxVUs: 3000,
      exec: 'seckill',
    },
  },
};

export function setup() {
  http.post(`${BASE}/reset?stock=${STOCK}`);   // 压测前重置
}

export function seckill() {
  const uid = `u-${__VU}-${__ITER}`;           // 每个请求一个唯一 uid
  const r = http.post(`${BASE}/seckill?uid=${uid}`);
  if (r.status === 200) okCount.add(1);
  else if (r.status === 410) soldOut.add(1);
  else if (r.status === 429) limited.add(1);
  else if (r.status === 403) overLimit.add(1);
  check(r, { 'status 是预期的': (x) => [200, 410, 429, 403].includes(x.status) });
}

export function teardown() {
  console.log('服务端统计: ' + http.get(`${BASE}/stats`).body);
}
```

**这里每个概念都用上了**：

- `constant-arrival-rate` → 开环，控制到达率是 1000/s
- `preAllocatedVUs: 500 / maxVUs: 3000` → 给足 VU，避免工具瓶颈
- `setup` → 压测前重置库存
- `Counter` × 4 → 把四种结局分别计数
- `check` → 断言状态码都在预期内
- `teardown` → 拉服务端计数，和 k6 的计数对账

**`__VU` 和 `__ITER`** 是 k6 的内置变量，分别表示当前 VU 序号和第几次迭代，拼进 uid 里保证唯一。

### 6.2. 跑出来的数据

```bash
k6 run -e BASE=http://127.0.0.1:8099 -e RATE=1000 -e STOCK=1000 oversell.js
```

关键输出：

```
     bought_ok......................: 1000     325.9/s
     soldout_410....................: 2000     651.8/s
     http_req_duration..............: avg=1.01ms  p(90)=1.29ms  p(95)=1.59ms
     http_req_failed................: 66.62%   （= 卖完后被拒的比例）
     http_reqs......................: 3002  978 RPS
```

服务端统计（`teardown` 拉的）：

```
{"ok":1000,"soldOut":2000,"overLimit":0,"limited":0,"noStock":0}
```

Redis 里的实际状态：

```
库存 = 0      已购用户数 = 1000
```

**怎么判断对不对**——三个数字必须相等：

| 指标 | 值 | 含义 |
| --- | --- | --- |
| `bought_ok` | 1000 | 成功买到的人数 |
| Redis 库存消耗 | 1000（从 1000 到 0） | 实际扣掉的数量 |
| Redis 已购用户数 | 1000 | 去重后的人数 |

**1000 = 1000 = 1000，成立。** 没超卖，没有用户买 2 件。

> `http_req_failed: 66.62%` 看着吓人，但这里**不是错误**——那 2000 个是库存卖完后被服务端正常拒绝的 410 响应。压测的失败率要结合业务语义看，不能一刀切。

### 6.3. 换场景：更极端的库存

把库存改小、速率改高，竞态窗口更密：

```bash
k6 run -e RATE=3000 -e STOCK=10 oversell.js
```

```
     bought_ok......................: 10       3.3/s
     soldout_410....................: 3239
     limited_429....................: 5753
```

服务端 `{"ok":10,...}`，Redis 库存 `0`、已购用户 `10`。**恰好 10 单，一件不多。**

### 6.4. 换场景：重复用户（连点、脚本刷）

前面两个场景 uid 全唯一，**限购逻辑根本没被压到**。真实秒杀里大量是重复请求。换一个脚本，uid 从固定池里随机取：

```javascript
// load/dup.js 的核心差异
const USERS = Number(__ENV.USERS || 200);

export function seckill() {
  const uid = `user-${Math.floor(Math.random() * USERS)}`;  // 从 200 人池里取
  // ...
}
```

```bash
k6 run -e RATE=1000 -e STOCK=100 -e USERS=200 dup.js
```

```
     bought_ok......................: 100
     overlimit_403..................: 1435
     soldout_410....................: 1466
```

服务端 `{"ok":100,"overLimit":1435,"soldOut":1466}`，Redis 库存 `0`、已购用户 `100`。

**100 = 100 = 100。** 1435 个重复请求被限购拦下，**没有任何用户买到第 2 件**。

再压极端边界——用户池比库存还小：

```bash
k6 run -e RATE=1000 -e STOCK=100 -e USERS=50 dup.js
```

```
     bought_ok......................: 50
     overlimit_403..................: 2950
```

服务端 `{"ok":50,"overLimit":2950}`，Redis 库存 `50`、已购用户 `50`。50 人各买 1 件，**剩余 50 库存不再被错扣**，2950 个后续请求全部被限购挡下。

### 6.5. 四组数据的总结

| 场景 | 成功单数 | Redis 库存 | 已购用户数 | 判定 |
| --- | --- | --- | --- | --- |
| 库存 1000 / 1000 QPS | 1000 | 0 | 1000 | ✓ |
| 库存 10 / 3000 QPS | 10 | 0 | 10 | ✓ |
| 库存 100 / 200 用户池 | 100 | 0 | 100 | ✓ |
| 库存 100 / 50 用户池 | 50 | 50 | 50 | ✓ |

**判据只有一个等式**：

$$\text{成功单数} = \text{库存消耗} = \text{去重用户数}$$

任何一组不等，就说明有一层漏了。

## 7. 三个必踩的坑

### 7.1. 压测工具自己成了瓶颈

**症状**：RPS 上不去，但延迟也还好，就是到某个数字就停。

**我踩过**：一开始服务端用 JDK 自带 `HttpServer`，`/ping` 完全不碰 Redis，却和业务接口一样卡在约 5000 RPS，还出现连接拒绝。**瓶颈在 HTTP 层，压出来的数字没法归因到业务**。

**解法**：先用一个空接口（`/ping`、静态文件）压一遍，**这个数字就是你的天花板**。业务接口的吞吐必须显著低于它，否则测的是框架，不是你的代码。换 Jetty 后基线到了 5030 RPS / p95 1ms，业务接口的 1000 RPS / p95 1.2ms 才有意义。

### 7.2. VU 不够，`dropped_iterations` 飙升

**症状**：报告里出现 `dropped_iterations`，而且数值很大。

**含义**：k6 想发请求，但没有空闲 VU，请求被丢弃。**这测的是工具瓶颈，不是服务端。**

**解法**：把 `preAllocatedVUs` 和 `maxVUs` 调大。如果调大后仍 dropped，说明服务端处理太慢，VU 全被占在等响应上——这时该看延迟，而不是调 VU。

### 7.3. 用闭环压测，测出假上限

**症状**：`vus: 100` 测出来只有 2000 RPS，以为服务端只能扛 2000。

**真相**：100 个 VU 每个发完等响应再发下一个，如果每个响应要 50ms，100 个 VU 最多 2000 RPS——**这是 VU 数和延迟决定的，跟服务端没关系**。

**解法**：测吞吐用 `arrival-rate`。`constant-vus` 只适合测「给定并发下的延迟」。

## 8. 进阶：从脚本到门禁

k6 最实用的能力是**阈值**——把性能变成 CI 硬门禁：

```javascript
export const options = {
  thresholds: {
    'http_req_duration': ['p(95)<500'],   // p95 超过 500ms，CI 失败
    'http_req_failed': ['rate<0.01'],     // 失败率超过 1%，CI 失败
  },
};
```

超过阈值，`k6 run` 返回非 0，CI 直接挂。性能退化就能被拦住，不用人看报告。

数据存成 JSON 做趋势对比：

```bash
k6 run --out json=result.json stress.js
```

## 9. 一句话总结

| 要点 | 做法 |
| --- | --- |
| 测吞吐 | 用 `arrival-rate`（开环），别用固定 VU（闭环） |
| 看延迟 | 看 **p95**，不看 avg |
| VU 给足 | `preAllocatedVUs` / `maxVUs` 调大，避免 `dropped_iterations` |
| 业务指标 | 用 `Counter` / `Rate` 自己定义，用 `check` 断言 |
| 压前重置 | `setup` 里重置状态，`teardown` 里拉服务端对账 |
| 先验证工具 | 先压空接口，确认天花板再测业务 |
| 进 CI | 用 `thresholds`，超了就让构建失败 |

**压测的正确姿势不是「跑起来看数字」，是「先想清楚要验证什么等式，然后设计脚本让这个等式能被检查」**。上面那个超卖案例，三个数字对得上，结论就成立；对不上，问题就在哪一层。

---

**复现**：脚本在 [labs/seckill/load](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill/load)——`oversell.js`（唯一用户）、`dup.js`（重复用户池）、`multi.js`（阶梯稳态）、`stress.js`（阶梯加压）。服务端 `lab.SeckillServer`（Jetty，8099）。前置依赖见 [labs/seckill/README.md](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill/README.md)。
