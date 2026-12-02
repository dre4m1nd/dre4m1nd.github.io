---
title: 秒杀方案：防超卖、每人限购、扛高并发，三层各自怎么落地
date: 2026-12-02 17:10:00
description: 一套能跑起来的秒杀方案。令牌桶讲清「放行和拒绝之后各发生什么」，限购区分「限 1 件」和「限 N 件」两种数据结构，并给出同用户 20 并发下的实测：Lua 恰好卖 2 件，拆成两步的写法超买 18 件。另有防超卖三写法、只限流会超卖 100 件、MySQL 五种扣减、prefetch 对消费吞吐的 17 倍影响。
categories:
  - 技术
tags:
  - Redis
  - RabbitMQ
  - MySQL
  - 并发
  - 架构
cover: /img/2026/12/seckill-design.jpg
---

> 这篇给的是一套**可以直接抄的方案**：流量进来先过令牌桶，扣减和限购在同一个 Lua 脚本里完成，抢到的单子进 MQ 异步落库，MySQL 做最后一道兜底。
>
> 每一层都说清楚三件事：**它挡什么、不挡什么、拆开会出什么事**。所有数字来自 `mvn exec:java` 的真实输出，代码在 [labs/seckill](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill)。
>
> 环境：Redis 7.4.12（6380）、MySQL 8.4.7（3307）、RabbitMQ 4.4.1（5674）、JDK 21、`jedis:5.2.0`。

## 1. 方案总览

```
请求 → [1] 令牌桶限流 → [2] Lua 扣减+限购 → [3] 入队返回 → [4] 消费落单 → [5] MySQL 兜底
        挡速率            挡总量与超买          挡接口耗时      搬洪峰        挡最终一致
```

| 层 | 挡什么 | 不挡什么 |
| --- | --- | --- |
| 令牌桶 | 每秒放多少请求进来 | 总量、谁抢到、抢到几件 |
| Lua 扣减 + 限购 | 超卖、超买、重复购买 | 请求速率 |
| RabbitMQ | 把洪峰摊到一段时间 | 处理速度本身 |
| MySQL 兜底 | 最终落库不超卖 | 高并发吞吐 |

**关键认知：令牌桶的「放行」不等于「抢到」。** 放行只是允许请求继续往下走，真正买没买到由扣减层决定。这两层是串联的，各有各的失败分支。

## 2. 第一层：令牌桶

### 2.1. 它解决什么

限流不是为了「拒绝用户」，是**保护后端**。三类限流器的差别：

| 方式 | 问题 |
| --- | --- |
| 固定窗口计数 | **窗口边界双倍放行**：第 1 秒末尾打 100 次、第 2 秒开头再打 100 次，200 次挤在 2ms 内全过 |
| 滑动窗口 | 解决边界问题，但**不允许突发**——后端空闲 10 秒，第 11 秒也只能放 100 个 |
| 令牌桶 | 允许突发，同时把长期平均压在 `rate` 上 |

秒杀开抢是**天然的尖峰**：平时每秒 10 个请求，开抢 1 秒内来 5 万个。固定窗口在边界上放行双倍；滑动窗口把尖峰全拒（虽然后端其实扛得住一小会儿）。令牌桶要的正是「**平时攒着，开抢时一次性花掉，花完就按速率慢慢来**」。

### 2.2. 状态只有两个变量

桶不需要真的存一堆令牌，只需要两个数：`tokens`（余额）和 `ts`（上次补充时间）。补充是**惰性**的——不设定时器，每次请求时按「过了多久」现算：

```
delta  = max(0, now - ts)                  -- 经过的秒数
tokens = min(capacity, tokens + delta * rate)
```

三个好处：**不需要后台任务**（没有定时器漂移）；**空闲期自动累积**（空 10 秒后下一次直接补满）；**任意精度**（`rate` 可以是 0.5）。

`min(capacity, ...)` 是封顶，把「突发上限」和「长期速率」彻底分开。

### 2.3. 两个参数怎么定

```lua
-- token_bucket.lua
-- KEYS[1]=桶 key  ARGV[1]=容量  ARGV[2]=每秒速率  ARGV[3]=取用数  ARGV[4]=当前时间(秒)
local key      = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate     = tonumber(ARGV[2])
local want     = tonumber(ARGV[3])
local now      = tonumber(ARGV[4])

local data   = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts     = tonumber(data[2])
if tokens == nil then tokens = capacity; ts = now end

local delta = math.max(0, now - ts)          -- 钳住时钟回拨
tokens = math.min(capacity, tokens + delta * rate)

if tokens >= want then
  tokens = tokens - want
  redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
  redis.call('EXPIRE', key, math.ceil(capacity / rate) + 1)
  return 1
else
  redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
  return 0
end
```

实测（容量 10、速率 5/s）：

```
瞬间连打 30 次：放行 10 次（容量 10）
打空后等 1s 再打 20 次：放行 5 次（速率 5/s）
```

**容量决定「一次能冲多猛」，速率决定「能持续多久」。** 调参直觉：`capacity` 设成「后端 1 秒内能消化完的最大尖峰」，`rate` 设成「后端能长期稳定处理的 QPS」。容量太小，开抢瞬间正常用户也被拒；容量太大，尖峰直接穿透到 DB。

### 2.4. 必须是一个脚本

```
Lua 原子           放行 100 次（应为 100）
Java 侧 GET+SET   放行 200 次（应为 100）  ← 超额一倍
```

`GET` 和 `SET` 是两次独立往返，中间的窗口足够别的线程读到同一份旧值。**Lua 脚本在 Redis 里是一条命令，执行期间其他命令排队**，所以「读-补-判-扣-写」没有窗口。

### 2.5. 放行和拒绝之后各发生什么

这是令牌桶最容易讲漏的部分。**放行不是终点**，它只是进入下一层；**拒绝也不是终点**，必须给用户一个明确的答复。

四种结局，来自两层串联：

| 令牌桶 | 后续扣减 | 用户看到 | 该怎么回 |
| --- | --- | --- | --- |
| 放行 | 成功 | 抢到了 | 返回订单号 |
| 放行 | 库存不足 | 没抢到（卖完了） | **明确说「已售罄」** |
| 放行 | 超限购 | 没抢到（已买过） | **明确说「每人限购 N 件」** |
| 拒绝 | 未执行 | 没抢到（太挤） | **「人数过多，稍后再试」+ `Retry-After`** |

实测 200 人抢 100 件、容量 500 全放行：

```
令牌桶拒绝 0、库存不足 100、超限购 0、成功 100
```

**100 个人「通过了限流」但一件没买到。** 「限流通过」和「抢到」是两个概念。

放行的请求必须继续走扣减，按返回码分流：

```java
if (take(j, bucket, 500, 1000) == 0) {
    return Resp.tooManyRequests(1);        // 拒绝分支
}

List<?> r = (List<?>) j.eval(seckill, ...);
switch ((int) (long) (Long) r.get(0)) {
    case  1: return Resp.ok(orderId);                              // 抢到了
    case  0: return Resp.gone("已售罄");                            // 库存不足
    case -1: return Resp.forbidden("每人限购 " + limit + " 件");    // 超限购
    case -2: return Resp.serviceUnavailable("活动未开始");          // 没预热
}
```

**`-2` 不能当成「售罄」**：库存 key 不存在是活动没开始或缓存被清，说「售罄」会误导用户。这也是 `seckill.lua` 单独留一个返回码的原因。

拒绝的请求有三种处理：

**直接拒绝（推荐）**——返回 `429`，带真实的恢复时间：

```
下次有令牌的时间 ≈ (1 - tokens) / rate   秒
```

桶空、速率 5/s 时是 0.2 秒；容量 500、速率 1000/s 时是 1ms。**给出真实值，客户端才不会立刻重试把服务打得更惨。**

**排队等待**——不拒绝，阻塞到有令牌，但要设超时。代价直接：每个等待的请求都占一个线程和一条 Redis 连接，200 并发等 200ms 就是 200 个线程被白白占住。只适合低并发或虚拟线程。

**降级返回**——只适合读接口。秒杀是写接口，返回「抢到了」但实际没扣库存是最坏的结果。

**顺序不能错**：必须是「限流 → 扣减 → 落单」。把限流放在扣减之后，等于既扣了库存又拒了用户，用户还会重试，直接把库存耗光。

## 3. 第二层：Lua 扣减 + 限购

### 3.1. 防超卖：三种写法，两种会错

```
先 GET 再 DECR（两次往返）      成功  116、库存剩   -16   ← 超卖 16 件
无条件 DECR                    成功  200、库存剩  -100   ← 超卖 100 件
Lua 原子扣减                   成功  100、库存剩     0   ← 正确
```

- **先 GET 再 DECR**：读到有库存就扣，两次往返之间别人也读到同样的值，于是都扣了
- **无条件 DECR**：`DECR` 本身原子，但**没有「够不够」的判断**，一路扣到负数
- **Lua 原子扣减**：判断和扣减之间没有窗口

### 3.2. 限购 1 件：用 set 判断「买过没有」

限购 1 件本质是布尔判断，`SET` 就够：

```lua
-- limit_1.lua
local stockKey  = KEYS[1]
local boughtKey = KEYS[2]      -- set
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])

-- 限购 1 件时只接受买 1 件
if want ~= 1 then
  return { -3, tonumber(redis.call('GET', stockKey) or '-1') }
end

local stockRaw = redis.call('GET', stockKey)
if not stockRaw then return { -2, -1 } end
local stock = tonumber(stockRaw)

if redis.call('SISMEMBER', boughtKey, uid) == 1 then
  return { -1, stock }
end
if stock < 1 then
  return { 0, stock }
end

redis.call('DECRBY', stockKey, 1)
redis.call('SADD', boughtKey, uid)
return { 1, stock - 1 }
```

**那个 `want ~= 1` 判断不能省。** `SISMEMBER` 只回答「买过没有」，不回答「买了几件」。允许 `want=5` 的话，用户第一次就能一次买走 5 件——限购形同虚设。

实测：

```
同一用户连抢 10 次：成功 1、拒绝 9、库存剩 99
一次买 2 张：code=-3（want 非法）、库存剩 100
2000 人抢 100 张：成功 100、库存剩 0、去重用户 100、70 ms
```

### 3.3. 限购 2 件（或 N 件）：必须用 hash 记数量

`set` 表达不了「已买 1 件还是 2 件」，必须换成 `hash` 计数：

```lua
-- limit_2.lua  返回 { code, 剩余库存, 该用户已买件数 }
local stockKey  = KEYS[1]
local boughtKey = KEYS[2]      -- hash: uid -> 已买件数
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])

local stockRaw = redis.call('GET', stockKey)
if not stockRaw then return { -2, -1, 0 } end
local stock = tonumber(stockRaw)

local bought = tonumber(redis.call('HGET', boughtKey, uid) or '0')

if bought + want > limit then
  return { -1, stock, bought }        -- 超限购
end
if stock < want then
  return { 0, stock, bought }         -- 库存不足，整单拒
end

redis.call('DECRBY', stockKey, want)
redis.call('HINCRBY', boughtKey, uid, want)
return { 1, stock - want, bought + want }
```

判断式是 `已买 + 本次 > 上限`，不是 `已买 >= 上限`。前者同时挡住两种越界：

- **分次买**：限 2 时，第 1 次 `0+1`、第 2 次 `1+1`、第 3 次 `2+1 > 2` 被拒
- **一次买超**：已买 1 件还想一次买 2 件，`1+2 > 2` 被拒

实测：

```
分三次各买 1 张：第1次 code=1 已买=1；第2次 code=1 已买=2；第3次 code=-1 已买=2；库存剩 98
一次买 2 张：code=1、已买=2、库存剩 98
库存 1 张时买 2 张：code=0（库存不足）、库存剩 1（不能被扣成 0）
已买 1 张再买 2 张：code=-1（超限购）、已买=1、库存剩 99
2000 人各抢 3 次（限购 2）：成功 100 单、库存剩 0、参与用户 76、总卖出 100、56 ms
```

最后一行：**100 张被 76 个用户分完**（限购 2 让更多人买得到，而不是一个人扫光），且 `总卖出 100 = 成功单数 100`。

### 3.4. 限购真正的考场：同一用户并发

前面所有测试里，同一个用户都是**串行重试**——第 2 次请求发出时第 1 次早已返回。这种情况连 `GET`+`SET` 都能对，证明不了任何东西。

限购唯一有意义的场景是**同一用户的多个请求同时到达**（连点、重试、多端同时点）。实测同一用户 20 并发：

```
限购 1、同一用户 20 并发：成功 1、实际已买 1   [OK]
限购 2、同一用户 20 并发：成功 2、实际已买 2   [OK]
限购 3、同一用户 20 并发：成功 3、实际已买 3   [OK]
```

**Lua 版本恰好卡在上限**，20 个并发一个都不多。

换成「先查限购、再扣减」两步的非原子写法：

```
限购 2、同一用户  5 并发：成功 5、实际已买 5    [BAD] 超买 3 件
限购 2、同一用户 20 并发：成功 20、实际已买 20  [BAD] 超买 18 件
```

**20 个并发、限购 2，实际买了 20 件，超买 18 件。** 原因是所有线程在窗口里都读到了 `bought=0`，各自判断「0+1 ≤ 2」通过，然后各自扣减。

这就是「限购和扣减必须在同一个脚本」的全部理由——不是形式要求，是**唯一能让限购生效的方式**。

### 3.5. 2000 人抢 100 件的完整结果

```
2000 人抢 100 件：成功 100 单、库存剩 0、去重用户 100
[OK] 恰好卖完，无人超买
```

**成功单数 = 库存 = 去重用户数 = 100**，三个数字必须相等。任何一个不等就说明有一层漏了。

## 4. 第三层：MQ 异步落单

前两层做完，用户已经知道自己抢没抢到。**落库不必让用户等**。

```
入队 500 条：48 ms（接口只做这一步就返回）
单消费者逐条处理 500 条：1733 ms（289 条/秒）
```

**接口快了，但系统没变快。** 48ms 只是「消息进了队列」，真实处理速度是消费端的 289 条/秒。**如果消费端不并发，搬过去反而更慢。**

### 4.1. prefetch 是消费端最大的杠杆

```
prefetch=  1：2000 条 1029 ms
prefetch= 10：2000 条  136 ms
prefetch=100：2000 条   60 ms
```

`prefetch=1` 时每条消息都要等上一条处理完并 ack 才发下一条，全程串行。**从 1 提到 100，吞吐提高 17 倍。**

但 prefetch 不是越大越好：它是客户端的内存缓冲，**且未 ack 的消息在客户端崩溃后会重投**——prefetch 越大，崩溃后重复处理的范围越大。所以落单必须幂等。

### 4.2. 落单幂等

MQ 是 at-least-once，同一条消息可能投两次。订单表用 `uid` 做主键：

```sql
create table orders (
    uid        varchar(64) primary key,   -- 天然挡住重复投递
    item_id    int not null default 1,
    qty        int not null default 1,
    created_at timestamp not null default current_timestamp
) engine=innodb;
```

插入冲突就当作已处理，不重试、不报错。

## 5. 第四层：MySQL 兜底

Redis 是内存，会丢；活动可能重启；极端情况下预扣和落库会不一致。**数据库自己必须也能防超卖。**

```
先 SELECT 再 UPDATE（无保护）   成功 200、库存剩  50   ← 丢失更新，只卖出 50 件
无条件 UPDATE qty = qty - 1    成功 200、库存剩 -100  ← 超卖 100 件
条件更新 where qty >= 1        成功 100、库存剩    0   ← 正确
CAS + version 字段             成功 100、库存剩    0   ← 正确
SELECT ... FOR UPDATE         成功 100、库存剩    0   ← 正确
```

**推荐 `where qty >= 1`**：一条 SQL 同时完成判断和扣减，不需要重试，也不占事务。

```sql
update stock set qty = qty - 1 where id = 1 and qty >= 1;
-- executeUpdate() 返回 0 = 库存不足，1 = 扣到了
```

**注意第一个结果**：「先 SELECT 再 UPDATE」不是超卖，是**丢失更新**——200 个线程都读到同一个值，最后写入者覆盖前面所有，**200 单只卖出 50 件**。这个错误比超卖更隐蔽，因为它不报错。

CAS 和悲观锁都正确，但高争用下有代价：CAS 的重试次数随并发线性上涨，悲观锁让所有线程排队等同一行。**秒杀这种热点行，`where qty >= 1` 最划算。**

### 5.1. 一个必须先解决的前置问题

第一版用「200 线程各开 `DriverManager.getConnection()`」，直接撞墙：

```
SQLNonTransientConnectionException: "Too many connections"
```

MySQL 8.4.7 `max_connections` 默认 **151**。**高并发的第一个瓶颈不是库存算法，是连接管理。** 上 HikariCP，`maximumPoolSize(20)`，所有实验才跑通。

## 6. 关键反证：只做限流会超卖

把第二层换成「直接 DECR，不判断」，其余不变：

```
只限流 + 扣减无判断：放行 200、库存剩 -100  ← 超卖 100 件
```

令牌桶放行了 200 个请求（容量 500，全过），这 200 个**全都扣了库存**，因为没有「够不够」的判断。**限流挡的是「多少人进来」，挡不住「进来的人买超」。**

## 7. 落地清单

| 层 | 必须做 | 常见错误 |
| --- | --- | --- |
| 令牌桶 | 读-补-判-扣-写全在一个 Lua；多实例 NTP 校时 | Java 侧 GET+SET（放行 200 而非 100） |
| 限流后 | 拒绝返 `429` + 真实 `Retry-After`；放行继续走扣减 | 拒绝时静默 `return`，用户只看到转圈 |
| 扣减 | Lua 里先判断再 `DECRBY`，或 SQL `where qty >= 1` | 先 GET 再 DECR；无条件 DECR |
| 限购 1 件 | `SISMEMBER` + **把 `want` 钉死为 1** | 允许一次买 N 件，限购被绕过 |
| 限购 N 件 | hash 记 `uid → 已买件数`，判断 `已买 + 本次 > 上限` | 用 set，只能做到限 1 件 |
| 限购+扣减 | 同一个脚本 | 分两步查，同用户并发超买 18 件 |
| 异步落单 | 订单表 `uid` 唯一索引；prefetch 按吞吐调 | 假设恰好一次投递 |
| 兜底 | MySQL 条件更新 | 依赖 Redis 一定不丢 |

**跨系统的一致性问题**：Redis 扣减成功、MQ 投递失败时，用户拿到「抢到了」却没有订单。Redis 和 MQ 之间没有事务，生产上要么用**本地消息表**（扣减结果落库，定时扫表投递），要么在消费端做补偿对账。**用户侧的答复要诚实**：投递失败时返回「订单处理中」，而不是直接说成功。

## 8. 跑起来

```bash
cd labs/seckill
docker run -d --name redis-lab -p 6380:6379 redis:7-alpine
docker run -d --name rabbit-seckill -p 5674:5672 rabbitmq:4-management
docker run -d --name mysql-lab -p 3307:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mysql:8.4
docker exec -i mysql-lab mysql -uroot < sql/init.sql

mvn -q compile
mvn -q exec:java -Dexec.mainClass=lab.Bench       # 防超卖 + 限购 + 限流 + 全链路
mvn -q exec:java -Dexec.mainClass=lab.LimitBench  # 限购 1 件 vs 2 件
mvn -q exec:java -Dexec.mainClass=lab.SameUser    # 同一用户并发，限购真正的考场
mvn -q exec:java -Dexec.mainClass=lab.DbBench     # MySQL 五种扣减
mvn -q exec:java -Dexec.mainClass=lab.MqBench     # 削峰与 prefetch
```

代码结构、Lua 脚本说明、返回码见 [labs/seckill/README.md](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill/README.md)。
