# seckill-lab

「防超卖 + 用户限购 + 高并发」的可复现实验代码。配套文章：[秒杀方案：防超卖、限购、高并发](/seckill-design/)。

不是框架，不是脚手架。每个 `main` 都直接打印实测数字，用来验证方案里哪些环节真的有效、哪些只是看起来有效。

## 快速开始

```bash
# 1. Redis（令牌桶、库存预扣）
docker run -d --name redis-lab -p 6380:6379 redis:7-alpine

# 2. MySQL（兜底扣减）
docker run -d --name mysql-lab -p 3307:3306 \
  -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mysql:8.4
docker exec -i mysql-lab mysql -uroot < sql/init.sql

# 3. RabbitMQ（异步落单，仅 MqBench 需要）
docker run -d --name rabbit-seckill -p 5674:5672 -p 15674:15672 \
  rabbitmq:4-management
```

端口刻意不用默认值（6379/3306/5672），避免和本机已有实例冲突。

## 跑实验

```bash
mvn -q compile

# 主实验：防超卖 + 用户限购 + 令牌桶 + 完整链路
mvn -q exec:java -Dexec.mainClass=lab.Bench

# MySQL 兜底层：五种扣减写法
mvn -q exec:java -Dexec.mainClass=lab.DbBench

# 削峰：入队耗时、消费吞吐、prefetch
mvn -q exec:java -Dexec.mainClass=lab.MqBench

# 用户限购：限购 1 张（set）与限购 2 张（hash 计数）
mvn -q exec:java -Dexec.mainClass=lab.LimitBench

# 同一用户并发：限购真正的考场（串行重试证明不了任何东西）
mvn -q exec:java -Dexec.mainClass=lab.SameUser
```

## 各个实验说明

| 类 | 验证什么 |
| --- | --- |
| `Bench` | 防超卖（GET+DECR / 无条件 DECR / Lua 原子）、用户累计限购、令牌桶突发与匀速、只限流会超卖、完整链路 |
| `DbBench` | MySQL 五种扣减：丢失更新、超卖、条件更新、CAS 重试、悲观锁 |
| `MqBench` | 入队 vs 消费的耗时差、单消费者吞吐、prefetch 1/10/100 的影响 |
| `LimitBench` | 限购 1 张 vs 2 张、整单拒绝、累计判断、set 实现不了限购 2 张 |
| `SameUser` | 同一用户 2/5/20 并发下的限购，以及「先查再扣」两步写法的超买 |
| `SeckillServer` | Jetty HTTP 服务，给 k6 压测用（/ping、/seckill、/stats、/reset） |

## 压测

并发正确性测试（上面那些 `mvn exec:java`）用的是固定线程数同时放行，测的是「有没有超卖」，不是吞吐。
吞吐要用 k6 开环压测：

```bash
# 1. 起服务
mvn -q exec:java -Dexec.mainClass=lab.SeckillServer

# 2. 另一个终端
k6 run -e BASE=http://127.0.0.1:8099 -e SCENE=ping    load/stress.js  # HTTP 层基线
k6 run -e BASE=http://127.0.0.1:8099 -e SCENE=seckill load/stress.js  # 完整业务链路
k6 run -e BASE=http://127.0.0.1:8099 -e RATE=5000     load/multi.js   # 指定恒定 RPS

# 防超卖验证：有限库存在高 QPS 下卖完，检查成功数是否恰好等于库存
k6 run -e BASE=http://127.0.0.1:8099 -e RATE=1000 -e STOCK=1000 load/oversell.js
# 重复用户场景（连点/脚本刷），验证限购与防超卖同时成立
k6 run -e BASE=http://127.0.0.1:8099 -e RATE=1000 -e STOCK=100 -e USERS=200 load/dup.js
```

`oversell.js` 用唯一 uid，压的是扣减层；`dup.js` 从固定用户池取 uid，压的是限购层。
两个脚本跑完都要对一遍：**服务端 ok 数 = 库存消耗 = Redis 已购用户数**，任何一个不等就是漏了。

两个脚本都用 `arrival-rate` 执行器——**开环**，按「每秒多少个请求」施压，与服务端响应速度无关。
闭环压测（固定 VU 等响应）测出来的是「这 N 个线程能产生多少压力」，不是服务端上限。

`stress.js` 阶梯 500 → 2000 → 5000 → 10000 → 15000；`multi.js` 单档稳态，用 `-e RATE=` 指定。

**服务端用 Jetty 而不是 JDK 自带 `HttpServer`**：后者在约 5000 RPS 就开始连接拒绝，
瓶颈落在 HTTP 层，压出来的数字没法归因到业务。

## Lua 脚本

在 `src/main/resources/`，运行时从 classpath 读，不写死字符串。

| 文件 | 作用 |
| --- | --- |
| `token_bucket.lua` | 令牌桶：容量（突发）+ 速率（匀速），读补充扣写全在一个脚本里 |
| `seckill.lua` | 扣减 + **累计**限购 + 防重复，返回 `{code, 剩余库存, 已买数量}` |
| `decr_only.lua` | 对照用：只扣减不判断（注意它本身仍是原子的） |
| `limit_1.lua` | 每人限购 1 张：用 set 判断「买过没有」，`want` 必须钉死为 1 |
| `limit_2.lua` | 每人限购 2 张：用 hash 记「已买几张」，判断 `已买 + 本次 > 上限` |

`seckill.lua` 的返回码：

| code | 含义 |
| --- | --- |
| `1` | 扣减成功 |
| `0` | 库存不足 |
| `-1` | 超过用户限购 |
| `-2` | 库存 key 不存在（没预热） |

## 设计要点

**限购是累计的，不是只防重复。** `seckill.lua` 用 hash 记 `uid -> 已买数量`，判断 `已买 + 本次 > 上限`。只判断「是否买过」的话，限购 3 就实现不了。

**限购 1 张和限购 2 张是两种数据结构。** 限 1 张只问「买过没有」，`SISMEMBER` 就够；限 2 张要问「买了几张」，必须用 hash 计数。`limit_1.lua` 里把 `want` 钉死为 1，因为 set 表达不了数量——允许一次买 5 张就等于没有限购。

**限流不能替代原子扣减。** 令牌桶管速率，不管总量。`Bench` 的场景 3c 会打出「放行 200、库存 -100」的超卖结果。

**限购和扣减必须同一个脚本。** 拆开做，两步之间能插进别的请求，用户会超买、库存会超卖。

**多实例部署要统一时钟。** 令牌桶的时间由客户端传入（Redis 在 Lua 里禁用 `TIME`），各实例必须 NTP 校时，否则令牌补充会错乱。

## 依赖版本

JDK 21，`jedis:5.2.0`、`mysql-connector-j:9.1.0`、`HikariCP:5.1.0`、`amqp-client:5.25.0`。
