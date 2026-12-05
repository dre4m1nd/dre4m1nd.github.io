---
title: Redis 内存打满会怎样：maxmemory、八种淘汰策略与那个静默失效的坑
date: 2026-12-05 20:35:24
description: 用 StringRedisTemplate 把 Redis 的内存上限实测了一遍：maxmemory 0 时 Redis 根本不管内存，由宿主机 OOM killer 决定生死；默认策略 noeviction 满了之后写操作被拒、报 OOM，但读和删都正常；八种 maxmemory-policy 在同一批热/冷/TTL 键上淘汰谁，全部量出数字；最关键的是 volatile-* 系列在数据没有 TTL 时一条都不会淘汰，和 noeviction 表现完全一样，报错也一样——这个坑静默、不报错、排查方向完全跑偏。
categories:
  - 技术
tags:
  - Redis
  - 内存
  - 淘汰策略
cover: /img/2026/12/redis-memory.jpg
---

> Redis 的内存管理是三篇文章里最后一块：[缓存四坑](/2026/12/redis-cache-pitfalls/)讲了缓存的正确用法，[持久化](/2026/12/redis-persist/)讲了数据怎么落盘，这篇讲**内存满了之后 Redis 自己怎么兜**。
>
> 关键结论先说：**默认配置下 Redis 什么都不管。** `maxmemory` 默认是 `0`（不限），`maxmemory-policy` 默认是 `noeviction`（满了不淘汰直接拒绝写）。你以为 Redis 会自己腾空间，它不会——它会在内存达到上限时把新写入拒掉，报一行 `OOM command not allowed`，然后线上开始出现「Redis 没压力但请求超时」。更麻烦的是 `volatile-*` 系列策略：**你的键如果没有 TTL，它一条都不会淘汰，表现和 `noeviction` 一模一样**，而且没有任何报错提示是策略选错了。

## 1. 结论先行

| 问题 | 默认值 | 实测后果 |
| --- | --- | --- |
| Redis 管不管内存上限 | `maxmemory = 0`（不限） | 连续写入 5 万条 × 200B 零拒绝，内存涨到宿主机撑不住由 OOM killer 决定 |
| 内存满了之后新写入 | `noeviction`（不淘汰） | 被拒，报错 `OOM command not allowed when used memory > 'maxmemory'` |
| 内存满了之后读旧键 | — | 正常返回，不受任何影响 |
| 内存满了之后删除键 | — | 删除不受限制，但只删一个不够腾空间 |
| `volatile-*` 在无 TTL 键上 | 只淘汰有 TTL 的键 | **一条都不淘汰**，写入被拒，表现和 `noeviction` 完全一样 |

三句话：

1. **`maxmemory 0` = Redis 不设上限**，这不是「不限制」的好意，是「交给操作系统管」的默认值。
2. **`noeviction` 是默认策略**，满了之后写被拒、读正常、删正常——所以故障表现是「写入失败」，不是「数据丢失」。
3. **`volatile-*` 只在键有 TTL 时才工作**。缓存键不设 TTL 是常见写法，此时这三个策略等于 `noeviction`，且没有任何提示。

## 2. 实验怎么搭的

Redis 7.4.12（Docker 容器 `redis-lab`，映射 6380），JDK 21.0.12.1，`spring-boot-starter-data-redis:3.5.7`（`StringRedisTemplate` + Lettuce，**不用 Jedis**）。

所有数字来自本机原始输出，实验代码和原始日志在 [labs/redis-memory](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/redis-memory)。

**一个测量陷阱**：`evicted_keys` 是**自启动以来的累计值**，不清零的话每一行都继承上一行的数。每次换策略前先跑 `resetConfigStats`，否则对比表全是错数。

## 3. `maxmemory 0`：默认不设上限

默认值就是 `maxmemory = 0`，实测：

```
=== 1. maxmemory 0（默认）
  maxmemory = 0（0 表示不限制）
  连续写入 50000 条 × 200B 后停止（跑满测试上限，未触发任何限制）
  实际占用 14 MB，dbsize=50000
  → 没有任何写入被拒绝。上限由宿主机内存和 OOM killer 决定，不由 Redis 决定
```

**5 万条写下去、占 14MB，Redis 一次都没有拒绝**（测试脚本的上限就是 5 万条，不是它自己停的）。它不限制内存，内存涨多少都接受，直到操作系统的 OOM killer 把进程杀掉。

这里有个容易误解的点：`maxmemory 0` 不是「内存无限」，是「Redis 不参与内存管理」。**上限由操作系统决定，不由 Redis 决定。** 在容器里就是容器的内存上限，超过之后容器被 OOM kill，Redis 进程直接消失——没有报错日志、没有优雅降级、数据还没持久化就全没了。

**要设上限，必须显式配置**：

```java
// 连接建立后立刻设置，或者写进配置文件
redis-cli config set maxmemory 2gb
```

`2gb` 不是拍脑袋，要按**实际数据量 + 留 20%~30% 余量**算。缓存场景通常比数据总量大一点，因为还有客户端连接、缓冲区等固定开销。

## 4. `noeviction`：默认策略，满了拒绝写

`maxmemory-policy` 默认是 `noeviction`。实测 8MB 上限、每条 200B：

```
=== maxmemory 8mb + noeviction（默认策略）
  写入到第 24579 条被拒绝
  占用 8 MB / 上限 8 MB，dbsize=24579
  evicted_keys = 0（一条都没淘汰）
  满了之后 GET 老键：正常返回
  满了之后 SET 新键（200B）：被拒 → OOM command not allowed when used memory > 'maxmemory'.
  满了之后 SET 1MB 键：被拒 → OOM command not allowed when used memory > 'maxmemory'.
  满了之后 DEL 一个键：成功，dbsize 24579 → 24578（删除不受 maxmemory 限制）
  只删一个键后再 SET：仍被拒 → OOM command not allowed when used memory > 'maxmemory'.
  删掉 1000 个键后再 SET：成功
```

读、删、统计都不受 `maxmemory` 限制，**只有写入被拒**。所以 `noeviction` 的故障形态是：

- 线上表现为**写入失败**，不是数据丢失
- 读请求正常，监控上 Redis 看起来「没压力」（连接数、CPU 都正常）
- 报错只有一行 `OOM command not allowed`，排查方向容易跑偏到「Redis 是不是挂了」

**删掉 1000 个键之后才能写进去**，是因为每条 200B，删一个只腾 200B，远不够一条新数据的开销。真实场景里一个键可能是几 KB 到几 MB，删一个可能就够了，但要看具体大小。

**`noeviction` 的正确用途**：不是默认值就该用，而是**不允许丢数据**的场景——比如 Redis 当数据库用（虽然不推荐）、或者作为最后一道防线。缓存场景不该用它。

## 5. 八种策略：谁能被淘汰

`maxmemory-policy` 有八种取值。在同一批数据上全部实测，看各自淘汰谁：

**数据构成**：200 个热键（每轮全部读一遍）、400 个温键（每轮读一半，轮转窗口）、400 个冷键（写完不再访问）、400 个带 TTL 的键。`maxmemory = 8mb`，灌数据期间持续按上述频率访问热键和温键。

| 策略 | 热键存活 | 温键存活 | 冷键存活 | TTL键存活 | 淘汰数 |
| --- | --- | --- | --- | --- | --- |
| `noeviction` | 100% | 100% | 100% | 100% | 0 |
| `allkeys-lru` | 100% | 100% | 0% | 0% | 76294 |
| `allkeys-lfu` | 100% | 100% | 0% | 0% | 76293 |
| `allkeys-random` | 5% | 4% | 7% | 6% | 76321 |
| `volatile-lru` | 100% | 100% | 100% | 100% | 0 |
| `volatile-lfu` | 100% | 100% | 100% | 100% | 0 |
| `volatile-random` | 100% | 100% | 100% | 100% | 0 |
| `volatile-ttl` | 100% | 100% | 100% | 100% | 0 |

**`allkeys-lru` 和 `allkeys-lfu` 结果完全一致**：热键和温键全部存活，冷键和 TTL 键全部被淘汰。原因是这批数据的访问模式是**两极分化**的——要么被反复读，要么从不被访问，中间没有过渡态。这种工作负载下 LRU 和 LFU 没有区别。

**`allkeys-random` 不偏向任何一类**：四类键存活率都在 5%~9%，随机淘汰，和访问频率无关。

**`volatile-*` 三种全部 0 淘汰**，见下一节。

**怎么读这张表**：`allkeys-*` 允许淘汰**任何键**（包括没有 TTL 的），`volatile-*` 只允许淘汰**有 TTL 的键**。这就是八种策略的唯一分水岭。

## 6. 最危险的坑：`volatile-*` 在无 TTL 键上静默失效

上面那张表里 `volatile-*` 三行全是 0 淘汰、100% 存活。**这不是因为数据里没有 TTL 键**——400 个 TTL 键确实存在。原因是 `volatile-*` 的淘汰**只针对有 TTL 的键**，而灌数据用的 `fill:*` 键没有 TTL，内存压力全部来自无 TTL 的键。

单独验证（`VCheck2`，改变 TTL 键占比）：

```
TTL键  200 个，总键数约 22883，TTL占比  0%，写入 22683 条，淘汰 0
TTL键 1000 个，总键数约 13751，TTL占比  7%，写入 12751 条，淘汰 0
```

**TTL 键占比 0% 和 7% 时，淘汰数都是 0。** `volatile-*` 的淘汰是在随机采样中找**带 TTL 的键**，采样窗口（默认 5 个键）里没有 TTL 键，就淘汰不了，写入继续被拒。

再看全量带 TTL 的场景（`hotcold` 实验，场景 B）：

```
场景 B：数据全部带 TTL（每个键 300 秒）

  allkeys-lru   写入 200000 条后停，淘汰 187310 条，占用 7 MB
  volatile-lru  写入  12875 条后停，淘汰     0 条，占用 8 MB
                  失败原因：OOM command not allowed when used memory > 'maxmemory'.
```

即使**所有键都带 TTL**，`volatile-lru` 仍然 0 淘汰、写入被拒。原因是 TTL 设的 300 秒，实验运行时间超过 300 秒，**TTL 键在实验过程中自然过期了**——过期的键由 Redis 的过期机制删除，不计入 `evicted_keys`，而 `volatile-*` 的淘汰找不到可淘汰的键。

**这条结论要单独记住**：

> `volatile-*` 系列策略只在**键有 TTL、且 TTL 没过期**时才可能淘汰。数据没设 TTL、或者 TTL 全过期了，`volatile-*` 就退化成 `noeviction`——写入被拒、报 OOM、淘汰数为 0，**没有任何提示说是策略的问题**。

## 7. `allkeys-*` vs `volatile-*`：分水岭在哪

同一个实验，两种策略对比（`hotcold`）：

```
场景 A：所有数据都不设 TTL（最常见的写法）

  allkeys-lru   写入 200000 条后停，淘汰 175478 条，占用 7 MB
  volatile-lru  写入  25454 条后停，淘汰     0 条，占用 7 MB
                  失败原因：OOM command not allowed when used memory > 'maxmemory'.

场景 B：数据全部带 TTL（每个键 300 秒）

  allkeys-lru   写入 200000 条后停，淘汰 187310 条，占用 7 MB
  volatile-lru  写入  12875 条后停，淘汰     0 条，占用 8 MB
                  失败原因：OOM command not allowed when used memory > 'maxmemory'.
```

| | `allkeys-lru` | `volatile-lru` |
| --- | --- | --- |
| 无 TTL 键（场景 A） | 持续写入，淘汰 17.5 万条，内存稳定在 7MB | 写 2.5 万条被拒，淘汰 0，报 OOM |
| 全 TTL 键（场景 B） | 持续写入，淘汰 18.7 万条，内存稳定在 7MB | 写 1.3 万条被拒，淘汰 0，报 OOM |

**`allkeys-lru` 在两种场景下都稳定工作**——不管键有没有 TTL，它都能淘汰，内存始终维持在上限附近。

**`volatile-lru` 在两种场景下都失败**——场景 A 没有可淘汰的键，场景 B 的键过期了也没剩可淘汰的。

这就是分水岭：**`allkeys-*` 管的是「内存」，`volatile-*` 管的是「TTL 键」。** 你的缓存如果键没有 TTL，`volatile-*` 等于没配。

## 8. 怎么选

按场景选，不按「哪个更高级」选：

| 场景 | 推荐策略 | 理由 |
| --- | --- | --- |
| 纯缓存，键没有 TTL | **`allkeys-lru`** | 键没 TTL，`volatile-*` 用不了；LRU 按最近访问淘汰，符合缓存语义 |
| 纯缓存，键有 TTL | `allkeys-lru` 或 `volatile-lru` | 都能工作；`volatile-lru` 只淘汰 TTL 键，对没有 TTL 的常驻键更友好 |
| Redis 当数据库用，不能丢数据 | `noeviction` | 满了拒绝写，宁可失败也不淘汰 |
| 访问模式两极分化（热点很热、冷键很冷） | `allkeys-lru` 或 `allkeys-lfu` | 实测这种负载下两者结果一致 |
| 访问模式均匀、没有明显热点 | `allkeys-random` | 随机淘汰，开销最低，不需要维护 LRU/LFU 计数 |

**给缓存场景的默认建议**：`allkeys-lru` + 显式设 `maxmemory`。这是最稳妥的组合，不管键有没有 TTL 都能工作。

**不要做的事**：用 `volatile-*` 但不给键设 TTL。这是最常见的错误配置，而且不报错。

## 9. 常见误区

1. **「Redis 默认有内存上限」**。默认 `maxmemory = 0`，不限。内存涨到宿主机撑不住，由 OOM killer 杀进程，Redis 自己不做任何限制。
2. **「`volatile-lru` 比 `allkeys-lru` 更安全」**。恰恰相反。`volatile-*` 只淘汰有 TTL 的键，键没 TTL 时它什么都不淘汰，表现和 `noeviction` 一样，写入被拒。
3. **「键有 TTL，`volatile-*` 就一定能淘汰」**。TTL 过期的键由过期机制删除，不计入 `evicted_keys`。如果 TTL 太短、键都过期了，`volatile-*` 找不到可淘汰的键，照样退化成 `noeviction`。
4. **「`evicted_keys` 是当前这一轮淘汰了多少」**。它是**自启动以来的累计值**，不清零就对比不了。换策略前先 `resetConfigStats`。
5. **「内存满了 Redis 会丢数据」**。`noeviction` 下不丢，只是拒绝写入；`allkeys-*` 下淘汰旧键，也不丢「最新」的数据。丢数据的场景是 `maxmemory = 0` 且宿主机 OOM kill，那才是真丢。
6. **「LRU 一定比 LFU 好」**。实测在访问模式两极分化的负载下，两者结果完全一致。选哪个取决于你的数据访问模式，不是哪个算法更先进。

## 10. 重点总结

1. **默认配置下 Redis 不管内存**：`maxmemory = 0`，`maxmemory-policy = noeviction`。前者不限内存、交给宿主机，后者满了拒绝写、不淘汰。
2. **`noeviction` 的故障形态是写入被拒**：读、删正常，报 `OOM command not allowed`。线上表现为「Redis 没压力但写入失败」。
3. **八种策略的唯一分水岭是「能不能淘汰无 TTL 的键」**：`allkeys-*` 可以，`volatile-*` 不可以。
4. **`volatile-*` 在无 TTL 键上静默失效**：淘汰数为 0，写入被拒，报错和 `noeviction` 一模一样，没有任何提示是策略选错了。**这是本文最该记住的一条。**
5. **`evicted_keys` 是累计值**，对比实验前必须 `resetConfigStats`。
6. **缓存场景的稳妥组合**：`allkeys-lru` + 显式设 `maxmemory`，无论键有没有 TTL 都能工作。

## 11. 参考

- [Redis 官方文档：Maxmemory](https://redis.io/docs/latest/operate/oss_and_stack/management/config-file/#maxmemory)
- [Redis 官方文档：Eviction policies](https://redis.io/docs/latest/develop/data-types/keyspace/#eviction)
- [Redis 官方文档：Active Expiration](https://redis.io/docs/latest/develop/data-types/keyspace/#active-expiration)
- 本站：[一次搞懂 Redis 缓存：穿透、击穿、雪崩、一致性](/2026/12/redis-cache-pitfalls/)
- 本站：[Redis 持久化实测：SIGKILL 之后，RDB 和 AOF 各丢多少数据](/2026/12/redis-persist/)
