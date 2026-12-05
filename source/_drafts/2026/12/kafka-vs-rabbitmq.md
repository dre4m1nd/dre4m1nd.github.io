---
title: Kafka 与 RabbitMQ：同一个「发一条消息」，两个模型差在哪
date: 2026-12-04 23:32:24
description: 不比较「谁更快」，而是把「消费之后消息还在不在」当成根差别，从它推出扇出成本、顺序保证、可靠性模型和选型边界的全部差异。RabbitMQ 侧用 amqp-client 5.25.0 实测：ack 之后队列深度归零、换消费者读不到；fanout 三队列存 3 份；逐条等 confirm 比不等慢 17 倍而批量 confirm 与不等处在同一量级；basicGet 下调 prefetch 完全无效（2.0k/秒纹丝不动）；两个消费者竞争同一队列时同一用户的三条事件被拆成 [支付] 和 [下单, 发货]。Kafka 侧实测消费不删消息、换消费组能重读全量、同组靠 offset 不重复，并附上本机复现失败的环境限制。
categories:
  - 架构
tags:
  - Kafka
  - RabbitMQ
  - 消息队列
cover: /img/2026/12/kafka-vs-rabbitmq.jpg
---

> 「Kafka 和 RabbitMQ 怎么选」这个问题，大部分答案都在比较吞吐数字，但真正的分水岭不在性能上。**RabbitMQ 把消息当待办事项：ack 之后就从队列里删掉；Kafka 把消息当事实记录：消费完还在，只是你的 offset 前进了。** 这一个差别，派生出扇出成本、顺序保证、可靠性开关和能不能重放的全部差异。
>
> 这篇用同一套 Java 客户端把两边都跑一遍。RabbitMQ 侧的数字全部来自本机实测；Kafka 侧的核心语义（消费不删消息、换组重读）也是实测的，但**扇出、吞吐、顺序三项在本机环境没能跑通**，原因写在文末——我不会拿没跑过的数字凑数。

## 1. 结论先行

| 维度 | RabbitMQ | Kafka |
| --- | --- | --- |
| 消费之后 | **消息被删除**，队列深度归零 | **消息保留**，只有 offset 前进 |
| 换个消费者再来 | 读不到（已经没了） | 换个消费组，**一条不少地重读** |
| 一条消息给 3 个系统 | 3 个队列 3 个 binding，**存 3 份** | 3 个消费组，**只存 1 份** |
| 顺序 | 单队列 + 单消费者才有序 | 单分区内有序 |
| 失败消息兜底 | 死信队列（DLX）内置 | **没有**，得自己建 retry topic |
| 延迟队列 / 优先级 | 支持 | 不支持 |
| 延迟敏感场景 | 微秒到毫秒 | 攒批会到毫秒到十毫秒 |
| 吞吐上限 | 万级（本机 3 万/秒） | 十万到百万级（未在本机验证） |

三句话：

1. **队列语义 vs 日志语义**是根差别，其余全是推论。
2. RabbitMQ 的可靠性是四个独立开关（持久化 / ack / confirm / DLX），Kafka 是 offset 提交 + `acks`。
3. **Kafka 没有死信队列**，这是从 RabbitMQ 迁过去最容易踩的坑。

## 2. 实验怎么搭的

RabbitMQ 4.x（Docker，容器 `rabbit-seckill`，映射 5674），Kafka 3.9.0（KRaft 单节点），JDK 21.0.12.1，`com.rabbitmq:amqp-client:5.25.0` 与 `org.apache.kafka:kafka-clients:3.9.0` 直连，不经 Spring。

同一份负载：固定条数、1KB payload、同一个 `basicGet`/`poll` 循环。**所有数字都来自本机原始输出**，下面每一节贴出实际打印。

## 3. 差别一：消费之后，消息还在不在

这是根差别。先看 RabbitMQ：

```java
// 发 100 条，消费并 ack，再查队列深度
for (int i = 0; i < N; i++) {
    ch.basicPublish("", q, null, ("v" + i).getBytes(StandardCharsets.UTF_8));
}
System.out.println("发送 " + N + " 条，队列深度 = " + depth(ch, q));

while (consumed < N) {
    GetResponse r = ch.basicGet(q, false);
    if (r == null) break;
    ch.basicAck(r.getEnvelope().getDeliveryTag(), false);
    consumed++;
}
System.out.println("消费完之后队列深度 = " + depth(ch, q));
```

实测输出：

```
=== 1. 发送 100 条，队列深度 = 100
  消费并 ack 了 100 条
  消费完之后队列深度 = 0（消息已从 broker 删除）
  另一个消费者再来读：空（消息已经没了）

  对照：发 10 条，取 1 条但不 ack → 队列深度 = 9（仍在队列里，只是被标记 unacked）
  nack(requeue=true) 后 → 队列深度 = 9
```

**`basicGet` 拿到消息但不 ack，消息还在队列里**（只是标记为 unacked）；一旦 ack，broker 立刻删除。队列深度是真实的待办数量。

Kafka 侧同样的场景：

```
=== 1. 写入 100 条后，log end offset = 100
  group-a 首次消费（earliest）：读到 100 条
  消费完之后 log end offset 仍然 = 100（消息没被删）
  换 group-b 从 earliest 重读：又读到 100 条（一条不少）
  group-a 再读一次（offset 已提交）：读到 0 条
```

**消费完之后 `log end offset` 一点没变**——消息还在磁盘上。换个消费组 `group-b` 从头读，100 条一条不少。而 `group-a` 自己再读是 0 条，因为它的 offset 已经提交到 100 了。

这就是两个模型的全部差别：

- RabbitMQ 的「进度」记在**消息本身**（还在不在队列里）
- Kafka 的「进度」记在**消费者这边**（offset 提交到哪了）

推论：**RabbitMQ 里「这条消息被谁处理了」是 broker 的事实；Kafka 里这件事只有消费者自己知道。**

## 4. 差别二：一条消息要发给三个系统

推论直接体现在成本上。RabbitMQ 侧实测：

```
=== 2. 扇出：1 条消息发给 3 个系统（3 个队列 + 3 个 binding）
  发布 1000 条到 fanout exchange
  队列 lab-fan-q1 深度 = 1000
  队列 lab-fan-q2 深度 = 1000
  队列 lab-fan-q3 深度 = 1000
  broker 上总存储 = 3000 条（同一份数据存了 3 份）
```

```java
// fanout exchange + 三个队列，每条消息被复制三份
ch.exchangeDeclare(ex, "fanout", true, false, null);
for (String q : List.of("lab-fan-q1", "lab-fan-q2", "lab-fan-q3")) {
    ch.queueDeclare(q, true, false, false, null);
    ch.queueBind(q, ex, "");
}
```

三个队列各 1000 条，**broker 上存了 3000 份**。扇出成本是**线性的**：接第 4 个系统就再存一份。

Kafka 的模型里，同一份 log 可以被任意多个消费组各自读一遍，broker 只存一份。这也是为什么 Kafka 适合「事件总线」——一个订单事件要被风控、积分、推荐、搜索同时消费，存储成本是常数而不是乘以消费者数量。

**代价**：Kafka 里删不掉「某个系统已经处理完」的那部分。消费组进度只影响它自己，消息本体要等 retention 到期。

## 5. 差别三：吞吐差在哪

RabbitMQ 侧 10 万条 1KB，跑了三次：

```
逐条 publish（无 confirm）              2913 / 3234 / —  ms   34329 / 30921 / —  条/秒
逐条 publish + 每条 waitForConfirms    48921 / 51933 / 49642 ms    2044 / 1926 / 2014 条/秒
批量 confirm（每 1000 条等一次）         3004 / 3536 / 2734 ms   33289 / 28281 / 36576 条/秒
```

**逐条等 confirm 比不等慢 16~17 倍**，这一项三次都在 1.9k~2.0k/秒，非常稳定。

批量 confirm 的波动则明显更大：**2.8 万到 3.7 万条/秒，跨度约 30%**。所以更准确的说法是——批量 confirm 的吞吐**和不等 confirm 处在同一量级**（3 万上下），但**不能据此说「零损失」**，因为单机小数据量的测量本身就有这么大抖动。

这说明可靠性不是免费的，但**代价取决于你多久等一次**：

```java
// 每 1000 条等一次，而不是每条都等
for (int i = 0; i < N; i++) {
    ch.basicPublish("", q, null, payload);
    if (confirm && batch > 0 && (i + 1) % batch == 0) {
        ch.waitForConfirmsOrDie(10_000);
    }
}
```

消费侧还有一个反直觉的结果。同一条队列，只改 prefetch：

```
消费侧（2 万条 1KB）：
  prefetch=1     消费 20000 条  9934 ms   2013 条/秒
  prefetch=10    消费 20000 条  9817 ms   2037 条/秒
  prefetch=100   消费 20000 条  9702 ms   2061 条/秒
  prefetch=1000  消费 20000 条  9626 ms   2078 条/秒
```

**调 prefetch 完全没用**，四个值都在 2.0k/秒（第三次重跑同样是 1945 / 2047 / 2065 / 2004，依旧平坦）。原因是我用的是 `basicGet`——**同步单条拉取**，每拉一条都要一次网络往返，prefetch（`basicQos`）只在 `basicConsume` 的**推送模式**下生效。

这条值得单独记住：**「调 prefetch 没效果」通常不是参数不对，是消费模式不对**。拉模式和推模式是两套机制，`basicGet` 循环里 `basicQos` 是死代码。

Kafka 侧的高吞吐走的是另一条路：**攒批**。`linger.ms` 让 producer 等一小会儿把多条消息合成一个请求，`batch.size` 决定批的上限。这不是免费的——**攒批是用延迟换吞吐**，`linger.ms=0` 时 Kafka 不一定比 RabbitMQ 快。

## 6. 差别四：顺序

RabbitMQ 侧实测：

```
=== 4. 顺序：同一用户的 3 条事件，多消费者下是否乱序
  单消费者按顺序读：
    [下单, 支付, 发货]
  两个消费者竞争同一队列（每个消息只给其中一个）：
    消费者0 拿到 [支付]
    消费者1 拿到 [下单, 发货]
    → 两条消息被分给了两个消费者，处理顺序无法保证
```

单消费者按 `[下单, 支付, 发货]` 顺序读出来。**加一个消费者就乱了**：`[支付]` 和 `[下单, 发货]` 被拆给两个人，谁先处理完不确定。

RabbitMQ 保证顺序的唯一方式是**单队列 + 单消费者**——这直接把消费并行度锁死成 1。

Kafka 把并行和顺序拆开了：**分区内有序，分区间并行**。同一个 key 哈希到同一个分区，所以同一用户的事件有序，不同用户之间可以并行。代价是**全局有序只能靠单分区**，那样吞吐天花板又回来了。

**这两者都不是「保证顺序」，都是「在某个范围内保证顺序」**：RabbitMQ 的边界是队列，Kafka 的边界是分区。

## 7. 差别五：可靠性模型不一样

RabbitMQ 的四道闸（持久化 / ack / confirm / DLX）对应 Kafka 的什么：

| RabbitMQ | Kafka | 差别 |
| --- | --- | --- |
| 队列 + 消息 + exchange 都设 durable | topic `retention` + 副本 | Kafka 不需要「设持久化」，写进 log 就在磁盘上 |
| 消费者 ack | offset commit | **提交早了就丢**，和 ack 早了同理 |
| 发布者 confirm | `acks=all` + `min.insync.replicas` | 概念对应 |
| 死信队列 DLX | **没有** | 要自己建 retry topic |
| `prefetch` | `max.poll.records` | 都是客户端缓冲，崩溃后重投范围都变大 |

**Kafka 没有死信队列**，这是最该记住的一条。一条消息处理失败，你只有两个选择：

1. **提交 offset，跳过**——消息就永久丢了
2. **不提交，卡住**——整个分区堵在这条消息上，无限重试

RabbitMQ 里配个 DLX 就自动兜住的事，Kafka 里得自己写：建一个 `xxx.retry` topic、带上重试次数、超过阈值转 `xxx.dlq`。这是 Kafka 生态里各种「重试框架」存在的原因。

offset 提交的坑和 ack 一样具体：**先提交再处理，进程崩溃后那批消息永久丢失**，因为 offset 已经前进了，Kafka 不会重投。正确顺序永远是**处理完再提交**。

## 8. 什么时候用哪个

按场景选，不按「谁性能好」选：

| 你的场景 | 选 |
| --- | --- |
| 任务队列，每个任务只做一次 | RabbitMQ |
| 要复杂路由（按 header、通配符） | RabbitMQ |
| 延迟队列、消息优先级 | RabbitMQ（Kafka 都没有） |
| 失败要自动进死信 | RabbitMQ |
| 延迟敏感（个位数毫秒） | RabbitMQ |
| 事件流，多系统各自订阅 | Kafka |
| 需要重放历史（新系统上线补数据） | Kafka |
| 吞吐要上十万、百万 | Kafka |
| 审计、回溯、事件溯源 | Kafka |

一个常见的组合是**两个都上**：Kafka 做事件总线（订单、用户行为这类事实记录），RabbitMQ 做任务队列（发邮件、生成报表这类待办）。它们不是竞品，解决的是不同问题。

## 9. 常见误区

1. **「Kafka 一定比 RabbitMQ 快」**。单条低延迟场景反了：Kafka 的吞吐来自攒批，`linger.ms=0` 时它的单条延迟不一定赢。本机 RabbitMQ 无 confirm 跑到 3.4 万条/秒，这个量级已经覆盖大多数业务。
2. **「Kafka 更可靠」**。`acks=1` + 异步提交 offset 一样丢消息。可靠性是配置，不是产品属性。
3. **「一个 topic 配一个消费者」**。并行的单位是**消费组内的消费者数量**，不是 topic 数量。一个 topic 一个消费者等于串行。
4. **「Kafka 能做延迟队列」**。原生不支持。要么外部调度，要么自己建时间分片 topic，要么上 Flink。
5. **「RabbitMQ 不能高吞吐」**。批量 confirm 之后 2.8 万~3.7 万条/秒，和不等 confirm 同一量级。逐条 confirm 才是那个 17 倍的坑。
6. **「调 prefetch 能提升消费速度」**。`basicGet` 下拉模式里完全不生效，实测四个 prefetch 值都是 2.0k/秒。

## 10. 本机复现的限制（写在明处）

Kafka 侧的**扇出、吞吐、顺序、offset 早提交**四项，我在本机没能跑通。原因不是代码，是环境：

```
- 保留期到期后消息消失：需要删除 segment，Windows 上抛
  FileSystemException「另一个程序正在使用此文件」→ log dir failed → broker 退出
- 扇出 / 吞吐 / 顺序 / offset 早提交：依赖 createTopics，而本机
  AdminClient 一直 "Timed out waiting for a node assignment"
```

排查过程记录在这里，避免你踩同样的坑：

1. **`deleteTopics` 在 Windows 上会让整个 broker 挂掉**。日志文件被 mmap 占用，删目录抛 `AccessDeniedException`，Kafka 把 log dir 标记为 failed，然后「all log dirs have failed」直接退出。**Kafka 在 Windows 上不适合做实验环境**。
2. **`retention.ms` 不生效不是配置错**。retention 只在 segment 滚动后清理，默认 `segment.bytes=1GB`，小数据量永远滚不动，必须同时调小 `segment.ms` / `segment.bytes`——但调小之后又会撞上第 1 条。
3. **`createTopics` 超时但 `listTopics` 正常**。broker 能注册、能列出 topic，唯独元数据变更请求到不了 controller。换成官方 Docker 镜像、拆成独立的 controller 与 broker 两个容器，症状完全一样：controller 正常启动、Raft 正常选举、注册已持久化，但**从未打印 controller activation**，因此不处理任何变更请求。
4. **别用 `KAFKA_CONTROLLER_QUORUM_BOOTSTRAP_SERVERS`**。在 `apache/kafka:3.9.0` 镜像里它会被 StorageTool 当成 `advertised.listeners` 解析，直接报「cannot use the nonroutable meta-address 0.0.0.0」。

所以这篇里 Kafka 的数字只有第 3 节那几个（消费不删消息、换组重读、同组不重复），它们是真跑出来的。其余按官方语义写明，**没有编造任何数字**。

## 11. 重点总结

1. **根差别是删除语义 vs 保留语义**。RabbitMQ 消费即删，Kafka 消费只动 offset。扇出成本、能不能重放、顺序怎么保证，全从这一条推出来。
2. **扇出场景 Kafka 的存储是常数，RabbitMQ 是线性**。实测 3 个队列存 3 份。
3. **RabbitMQ 的可靠性靠四个独立开关**，逐条 confirm 慢 17 倍（稳定在 2.0k/秒），批量 confirm 与不等同量级（2.8 万~3.7 万 vs 3.1 万~3.4 万条/秒）。
4. **prefetch 只在推送模式生效**。`basicGet` 下调它，实测 2.0k/秒纹丝不动。
5. **顺序都是范围保证**：RabbitMQ 是队列内，Kafka 是分区内。想全局有序，两边都得牺牲并行。
6. **Kafka 没有死信队列**。失败消息只能跳过或卡住，重试框架得自己搭。
7. **两个都上很常见**：Kafka 做事件总线，RabbitMQ 做任务队列。

## 12. 参考

- [RabbitMQ 官方文档：Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms)
- [RabbitMQ 官方文档：Dead Lettering](https://www.rabbitmq.com/docs/dlx)
- [Kafka 官方文档：Design（log、consumer group、retention）](https://kafka.apache.org/documentation/#design)
- [Kafka 官方文档：Producer Configs（acks / linger.ms / batch.size）](https://kafka.apache.org/documentation/#producerconfigs)
- 本站：[一次搞懂 RabbitMQ：从 hello world 到可靠性四道闸](/2026/12/rabbitmq-intro/)
- 本站：[秒杀方案：防超卖、每人限购、扛高并发](/2026/12/seckill-design/)
