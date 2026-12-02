---
title: 秒杀方案：防超卖、用户限购、扛高并发，三层各自怎么落地
date: 2026-12-02 17:10:00
description: 一套能跑起来的秒杀方案，不是写法横评。Redis 令牌桶挡流量、Lua 脚本做原子扣减与累计限购、RabbitMQ 异步落单、MySQL 兜底，每层都给出可直接抄的脚本和实测数字：只做限流会超卖 100 件；限购必须累计判断（只看「是否买过」实现不了限 3 件）；扣减和限购拆开做用户就会超买；200 线程各开连接会先撞 MySQL 的 max_connections=151。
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

> 这篇给的是一套**可以直接抄的方案**：流量进来先过令牌桶，扣减和限购在同一个 Lua 脚本里完成，抢到的单子进 MQ 异步落库，MySQL 做最后一道兜底。每一层都说清楚「它挡什么、不挡什么」，以及**拆开会出什么事**。
>
> 代码在仓库里：[labs/seckill](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill)，`mvn exec:java` 直接跑出下面所有数字。环境：Redis 7.4.12（6380）、MySQL 8.4.7（3307）、RabbitMQ 4.4.1（5674）、JDK 21、`jedis:5.2.0`。

## 1. 方案总览

```
请求 → [1] 令牌桶限流 → [2] Lua 原子扣减+限购 → [3] 入队返回 → [4] 消费落单 → [5] MySQL 兜底
        挡速率            挡总量与超买          挡接口耗时      搬洪峰        挡最终一致
```

| 层 | 挡什么 | 不挡什么 | 实测依据 |
| --- | --- | --- | --- |
| 令牌桶（Redis Lua） | 每秒放多少请求进来 | 总量、谁抢到、抢到几件 | 只限流不做判断 → **超卖 100 件** |
| Lua 扣减 + 限购 | 超卖、超买、重复购买 | 请求速率 | 拆开做 → 用户能超买 |
| RabbitMQ | 把洪峰摊到一段时间 | 处理速度本身 | 入队 123ms，消费 303 条/秒 |
| MySQL 兜底 | 最终落库不超卖 | 高并发吞吐 | 无条件 UPDATE → **超卖 100 件** |

**三层不是可选项，是各自的补位。** 下面每一节都给出「不做会怎样」的实测。

## 2. 第一层：令牌桶，挡的是速率

令牌桶只解决一个问题：**每秒最多放多少个请求进来**。它不判断库存，也不判断用户买过没有。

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

### 2.1. 容量管突发，速率管匀速

```
=== 令牌桶（容量 10、补充 5/s）
  瞬间连打 30 次：放行 10 次（容量 10）
  打空后等 1s 再打 20 次：放行 5 次（速率 5/s）
```

瞬间 30 次只放 10 次——**突发上限 = 容量**。打空后等 1 秒只补 5 个——**匀速 = 速率**。调容量和速率就是在「允许的瞬时冲击」和「长期平均压力」之间取舍。

### 2.2. 必须是一个脚本

```
Lua 原子           放行 100 次（应为 100）
Java 侧 GET+SET   放行 200 次（应为 100）  ← 超额一倍
```

`GET` 和 `SET` 是两次独立往返，中间的窗口足够别的线程读到同一份旧值。**Lua 脚本在 Redis 里是一条命令，执行期间其他命令排队**，所以「读-补-判-扣-写」没有窗口。

### 2.3. 多实例要统一时钟

脚本的时间由客户端传入，因为 **Redis 在 Lua 里禁用了 `TIME` 命令**。代价是各实例必须 NTP 校时——时钟快 3 秒的实例会算出 `delta=3` 凭空补令牌，慢的实例则补不到。

## 3. 第二层：Lua 扣减 + 限购，挡的是总量

这是整套方案的核心。**库存判断、累计限购、扣减必须在同一个脚本里**。

```lua
-- seckill.lua
-- KEYS[1]=库存  KEYS[2]=用户已购 hash(field=uid, value=已买数量)
-- ARGV[1]=uid   ARGV[2]=想买数量   ARGV[3]=每人限购上限
-- 返回 {code, 剩余库存, 该用户已买数量}
local stockKey  = KEYS[1]
local boughtKey = KEYS[2]
local uid       = ARGV[1]
local want      = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])

local stockRaw = redis.call('GET', stockKey)
if not stockRaw then return { -2, -1, 0 } end      -- 没预热，别当成 0 库存静默失败
local stock = tonumber(stockRaw)

local bought = tonumber(redis.call('HGET', boughtKey, uid) or '0')

if bought + want > limit then return { -1, stock, bought } end   -- 超限购
if stock < want then return { 0, stock, bought } end             -- 库存不足

redis.call('DECRBY', stockKey, want)
redis.call('HINCRBY', boughtKey, uid, want)
return { 1, stock - want, bought + want }
```

返回码：`1` 成功、`0` 库存不足、`-1` 超限购、`-2` 未预热。

### 3.1. 防超卖：三种写法，两种会错

```
先 GET 再 DECR（两次往返）      成功  103、库存剩    -3   ← 超卖 3 件
无条件 DECR                    成功  200、库存剩  -100   ← 超卖 100 件
Lua 原子扣减                   成功  100、库存剩     0   ← 正确
```

- **先 GET 再 DECR**：读到有库存就扣，两次往返之间别人也读到了同样的值，于是都扣了。
- **无条件 DECR**：`DECR` 本身原子，但**没有「够不够」的判断**，一路扣到负数。
- **Lua 原子扣减**：判断和扣减之间没有窗口。

### 3.2. 用户限购：必须是「累计」，不是「是否买过」

这是最容易做错的地方。只判断「这个用户是否已经买过」（比如用 `SISMEMBER`），**只能实现限购 1 件**。要支持限购 N 件，必须记录**已买数量**：

```lua
local bought = tonumber(redis.call('HGET', boughtKey, uid) or '0')
if bought + want > limit then return { -1, stock, bought } end
```

实测：

```
同一用户连抢 10 次：成功 1、拒绝 9，库存剩 99
一次买 5 件（限购 1）：code=-1，库存剩 100（应为 100）
限购 3，连抢 4 次：成功 3 次（应为 3）
2000 人抢 100 件：成功 100 单、库存剩 0、去重用户 100
```

**「一次买 5 件（限购 1）」必须是整单拒绝**，不能只扣一部分——否则用户会拿到 1 件却以为自己买了 5 件。脚本里先判断再扣减，天然满足。

**为什么限购和扣减必须在同一个脚本**：拆成「先查限购、再扣库存」两步，中间能插进同一个用户的另一个请求，两个请求都通过了限购检查，用户就超买了。

### 3.3. 2000 人抢 100 件的完整结果

```
2000 人抢 100 件：成功 100 单、库存剩 0、去重用户 100
[OK] 恰好卖完，无人超买
```

**成功单数 = 库存 = 去重用户数 = 100**，三个数字必须相等。任何一个不等就说明有一层漏了。

## 4. 第三层：MQ 异步落单，搬的是洪峰

前两层做完，用户已经知道自己抢没抢到。**落库不必让用户等**。

```
入队 500 条：123 ms（接口只做这一步就返回）
单消费者逐条处理 500 条：1651 ms（303 条/秒）
```

**接口快了，但系统没变快。** 123ms 只是「消息进了队列」，真实处理速度是消费端的 303 条/秒。**如果消费端不并发，搬过去反而更慢。**

### 4.1. prefetch 是消费端最大的杠杆

```
prefetch=  1：2000 条 1023 ms
prefetch= 10：2000 条  146 ms
prefetch=100：2000 条   70 ms
```

`prefetch=1` 时每条消息都要等上一条处理完并 ack 才发下一条，全程串行。**从 1 提到 100，吞吐提高 14.6 倍。**

但 prefetch 不是越大越好：它是客户端的内存缓冲，**且未 ack 的消息在客户端崩溃后会重投**——prefetch 越大，崩溃后重复处理的范围越大。所以落单必须幂等。

### 4.2. 落单幂等

MQ 是 at-least-once，同一条消息可能投两次。订单表用 `uid` 做**主键或唯一索引**：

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
先 SELECT 再 UPDATE（无保护）   成功 200、库存剩  47   ← 丢失更新，只卖出 53 件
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

**注意第一个结果**：「先 SELECT 再 UPDATE」不是超卖，是**丢失更新**——200 个线程都读到同一个值，最后写入者覆盖前面所有，**200 单只卖出 53 件**。这个错误比超卖更隐蔽，因为它不报错。

CAS 和悲观锁都正确，但高争用下有代价：CAS 的重试次数随并发线性上涨（10 并发 1.9 次/单，200 并发 18.8 次/单），悲观锁让所有线程排队等同一行。**秒杀这种热点行，`where qty >= 1` 最划算。**

### 5.1. 一个必须先解决的前置问题

第一版用「200 线程各开 `DriverManager.getConnection()`」，直接撞墙：

```
SQLNonTransientConnectionException: "Too many connections"
```

MySQL 8.4.7 `max_connections` 默认 **151**。**高并发的第一个瓶颈不是库存算法，是连接管理。** 上 HikariCP，`maximumPoolSize(20)`，所有实验才跑通。

## 6. 完整链路实测

2000 个用户抢 100 件，每人限购 1 件，四层全开：

```
=== 完整链路（令牌桶 + Lua 扣减 + 限购）
  令牌桶拒绝 0、库存不足 100、超限购 0、成功 100
  库存剩 0，耗时 49 ms
  [OK] 恰好卖完，无超卖
```

### 6.1. 关键反证：只做限流会超卖

这是整篇文章最重要的一组对照——**把第二层换成「直接 DECR，不判断」**：

```
只限流 + 扣减无判断：放行 200、库存剩 -100  ← 超卖 100 件
```

令牌桶放行了 200 个请求（容量 500，全过了），这 200 个请求**全都扣了库存**，因为没有「够不够」的判断。**限流挡的是「多少人进来」，挡不住「进来的人买超」。**

## 7. 落地清单

| 层 | 必须做 | 常见错误 |
| --- | --- | --- |
| 令牌桶 | 读-补-判-扣-写全在一个 Lua；多实例 NTP 校时 | Java 侧 GET+SET（放行 200 而非 100） |
| 扣减 | Lua 里先判断再 `DECRBY`，或 SQL `where qty >= 1` | 先 GET 再 DECR；无条件 DECR |
| 限购 | hash 记 `uid → 已买数量`，判断 `已买 + 本次 > 上限` | 只判断「是否买过」（限 1 件就写死） |
| 限购+扣减 | 同一个脚本 | 分两步查，用户超买 |
| 异步落单 | 订单表 `uid` 唯一索引；prefetch 按吞吐调 | 假设恰好一次投递 |
| 兜底 | MySQL 条件更新 | 依赖 Redis 一定不丢 |

**跨系统的一致性问题**：Redis 扣减成功、MQ 投递失败时，用户拿到「抢到了」却没有订单。Redis 和 MQ 之间没有事务，生产上要么用**本地消息表**（扣减结果落库，定时扫表投递），要么在消费端做补偿对账。

## 8. 跑起来

```bash
cd labs/seckill
docker run -d --name redis-lab -p 6380:6379 redis:7-alpine
docker run -d --name rabbit-seckill -p 5674:5672 rabbitmq:4-management
docker run -d --name mysql-lab -p 3307:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mysql:8.4
docker exec -i mysql-lab mysql -uroot < sql/init.sql

mvn -q compile
mvn -q exec:java -Dexec.mainClass=lab.Bench      # 防超卖 + 限购 + 限流 + 全链路
mvn -q exec:java -Dexec.mainClass=lab.DbBench    # MySQL 五种扣减
mvn -q exec:java -Dexec.mainClass=lab.MqBench    # 削峰与 prefetch
```

代码结构、Lua 脚本说明、返回码见 [labs/seckill/README.md](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/seckill/README.md)。
