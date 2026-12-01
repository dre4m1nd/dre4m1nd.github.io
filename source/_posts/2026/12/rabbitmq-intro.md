---
title: 一次搞懂 RabbitMQ：从 hello world 到可靠性四道闸
date: 2026-12-01 10:52:38
description: 用 Java 原生 amqp-client 把 RabbitMQ 4.4.1 跑了一遍：四种 exchange 的投递矩阵、prefetch 默认不限导致一次抓空 50 条、noAck=true 时消费者崩溃永久丢 2 条、处理完没 ack 就崩让 99 元扣成 198 元、basicPublish 无返回值而 confirm channel 才告诉你被拒、reject-publish 溢出的消息不进死信、4.4 禁止 transient 队列且失败是连接级 541。末尾附 Spring AMQP 的三个默认值。
categories:
  - 技术
tags:
  - RabbitMQ
  - 消息队列
  - Java
cover: /img/2026/12/rabbitmq-intro.jpg
---

> 消息队列解决的三个问题——解耦、削峰、异步——一句话就能讲完，但 RabbitMQ 的坑几乎全在「默认值」上：`prefetch` 默认不限、`noAck` 一旦打开就永久丢消息、`basicPublish` 没有返回值所以你不知道消息是不是被拒了。这篇从 10 行的 hello world 开始，把四道可靠性闸门逐个用 Java 跑出数字：**入队 3 条崩在第一条，丢 2 条；99 元的扣款被执行成 198 元；队列满了发 5 条只进 3 条，前 2 条无影无踪。**
>
> 环境：RabbitMQ 4.4.1（Docker，`rabbitmq:4-management`，映射 5673/15673），JDK 21.0.12.1，`com.rabbitmq:amqp-client:5.25.0`（Spring Boot 3.5.7 的 `spring-boot-starter-amqp` 传递依赖）。所有数字来自本机原始输出。

## 1. 结论先行

| 问题 | 默认值 | 实测后果 |
| --- | --- | --- |
| 消费者一次能抓多少条 | `prefetch=0` 即**不限** | 50 条一次性全部投给消费者，全在内存里未 ack |
| 消费失败会不会重投 | 取决于 ack 模式 | `noAck=true`：入队 3 条、处理 1 条就崩 → **永久丢 2 条** |
| 重投会不会重复执行 | at-least-once | 处理完但没 ack 就崩 → 消息重投 → **99 元扣两次** |
| 发布能不能知道失败 | 普通 channel **不能** | 队列上限 3 条时发 5 条，`basicPublish` 全部静默成功，实际只进 3 条 |
| 消息过期/被拒去哪 | 无 DLX 则**丢弃** | 配了 DLX 才进死信；但 `x-overflow: reject-publish` 溢出的**不进死信** |
| 能不能建临时队列 | 4.4 起**禁止** non-durable + non-exclusive | 声明直接触发**连接级 541**，channel 侧只看到 `null` |

三句话：

1. **消息不直接进队列**，先进 exchange，再由 binding 决定投给哪些队列。四种 exchange 的区别就是「routing key 怎么比」。
2. **可靠性是四个独立开关**：持久化（消息 + 队列）、ack（消费者确认）、confirm（发布者确认）、DLX（失败兜底）。少一个就漏一类消息。
3. **RabbitMQ 4.x 把一批「能用但不该用」的东西禁了**，而且失败方式是连接级的，排查起来毫无线索。

## 2. 先跑起来

```bash
# 作用：起一个带管理界面的 RabbitMQ 4.4（5673 避开本机可能已占的 5672）
docker run -d --name rmq -p 5673:5672 -p 15673:15672 rabbitmq:4-management
```

管理界面 `http://127.0.0.1:15673`，账号密码都是 `guest`。

### 2.1. 十行代码发一条收一条

```java
// 作用：最小可运行 —— 声明队列、发一条、收一条、ack
ConnectionFactory f = new ConnectionFactory();
f.setUri("amqp://guest:guest@127.0.0.1:5673");

try (Connection conn = f.newConnection();
     Channel ch = conn.createChannel()) {

  // durable=true 才能扛住 broker 重启；4.4 起非 durable 队列默认被禁
  ch.queueDeclare("hello", true, false, false, null);
  ch.queuePurge("hello");

  ch.basicPublish("", "hello",
      MessageProperties.PERSISTENT_TEXT_PLAIN,
      "hello rabbitmq".getBytes(StandardCharsets.UTF_8));

  ch.basicConsume("hello", false, new DefaultConsumer(ch) {
    @Override
    public void handleDelivery(String tag, Envelope env,
                               AMQP.BasicProperties props, byte[] payload) throws IOException {
      System.out.println("收到: " + new String(payload, StandardCharsets.UTF_8)
          + " redelivered=" + env.isRedeliver());
      ch.basicAck(env.getDeliveryTag(), false);
    }
  });
}
```

```text
服务端版本: 4.4.1
已发送: hello rabbitmq
发送后队列深度: 1
收到: hello rabbitmq (redelivered=false deliveryTag=1)
ack 后队列深度: 0
```

`basicPublish` 的第一个参数是 **exchange 名**，空串表示「默认 exchange」——它是个隐式的 direct exchange，routing key 直接当队列名用。这就是为什么 hello world 看起来像「直接发给队列」。

### 2.2. 一个反直觉的时序细节

同一条 channel 上 `basicPublish` 之后立刻 `queueDeclarePassive` 查深度，第一次查是 0：

```text
发 m0 后立刻 declarePassive: 0
发 m1 后立刻 declarePassive: 1
发 m2 后立刻 declarePassive: 2
300ms 后: 3
```

不是消息丢了，是 **publish 是单向的**（fire-and-forget），broker 处理完才反映在队列深度上。上一条的 `declarePassive` 恰好充当了下一条的同步点。**这也预告了第 7 节的核心问题：`basicPublish` 不告诉你结果。**

## 3. 核心概念：exchange、queue、binding、routing key

一条消息的路径是固定的四步：

```text
producer → exchange --(binding: routing key 匹配)--> queue → consumer
```

- **exchange**：只做路由决策，自己不存消息。
- **queue**：唯一存消息的地方。
- **binding**：exchange 和 queue 之间的规则。
- **routing key**：producer 写在消息上的标签，exchange 拿它和 binding 比。

关键点：**同一条消息可以进多个队列**（fanout 或 topic 多命中），也可以一个都不进（没人绑定，消息直接丢，且**不报错**）。

## 4. 四种 exchange：一张投递矩阵

每种 exchange 单独建、单独测，避免 binding 互相干扰（我第一版把三种 binding 挂在同一个 topic exchange 上，结果 `order.#` 的命中被算到了 `order.*` 头上，白查了一轮）。

```text
--- direct
  binding=error            rk=error                -> 命中
  binding=error            rk=info                 -> 未命中
  binding=info             rk=info                 -> 命中

--- fanout
  binding=ignored          rk=anything             -> 命中
  binding=ignored          rk=                     -> 命中

--- topic
  binding=order.*          rk=order.created        -> 命中
  binding=order.*          rk=order.created.paid   -> 未命中
  binding=order.#          rk=order.created.paid   -> 命中
  binding=order.#          rk=order                -> 命中
  binding=*.error          rk=app.error            -> 命中
  binding=*.error          rk=a.b.error            -> 未命中
  binding=#.error          rk=a.b.error            -> 命中
  binding=#                rk=any.thing.here       -> 命中

--- headers
  binding=format=pdf       rk=ignored              -> 命中
```

| 类型 | 匹配规则 | 典型用途 |
| --- | --- | --- |
| `direct` | routing key **完全相等** | 按类型分发（error / info） |
| `fanout` | **忽略 routing key**，投给所有绑定队列 | 广播、事件通知 |
| `topic` | `*` 恰好一个词，`#` 零到多个词 | 按层级订阅（`order.*`、`#.error`） |
| `headers` | 按消息头匹配，`x-match=all` / `any` | 多维度路由，少用 |

**`topic` 的两个符号必须记准**：

- `order.*` 命中 `order.created`，**不命中** `order.created.paid`（`*` 只替一个词）。
- `order.#` 命中 `order`、`order.created`、`order.created.paid`（`#` 替零到多个）。

`headers` 有个额外要求：**binding 上配的参数必须真的出现在消息头里**。只写 binding 不写 header，一条都投不中：

```java
// 作用：headers exchange 要消息头带同样的键值，光配 binding 不够
Map<String, Object> headers = new HashMap<>();
headers.put("format", "pdf");
AMQP.BasicProperties props = new AMQP.BasicProperties.Builder().headers(headers).build();
ch.basicPublish(ex, "", props, payload);
```

## 5. 工作队列：多个消费者怎么分

同一个队列挂多个消费者时，broker 轮流投递（round-robin），每个消费者一次拿多少由 `prefetch`（`basicQos`）决定。

### 5.1. 默认值是不限

50 条消息，消费者故意不 ack，只改 `prefetch`：

```text
prefetch=0: 已投递未 ack=50, 队列剩余=0
prefetch=1: 已投递未 ack=1, 队列剩余=49
prefetch=10: 已投递未 ack=10, 队列剩余=40
```

`prefetch=0` 就是「不限」——broker 把整个队列倒给这个消费者，全堆在它的内存里。**消费者这时崩了，50 条全部回队重投；如果消费者慢，50 条就干等在一个进程里，其他消费者闲着。**

### 5.2. 为什么不是越小越好

`prefetch=1` 最公平，但吞吐最低：每条都要等上一次 ack 才发下一条，网络往返成为瓶颈。实践中常见 10~100，取决于单条处理耗时和消费者数量。**判断标准：`prefetch × 消费者数 ≈ 期望的并发处理量`**，而不是拍脑袋写个 1。

## 6. 第一道闸：ack 模式

`basicConsume` 的第二个参数就是 ack 开关。

### 6.1. `noAck=true`：broker 发出去就删

```text
入队 3 条，队列深度=3
broker 一次性推给消费者 3 条 [m0, m1, m2]，消费者只处理了 [m0] 就崩溃
队列剩 0 条 -> 永久丢失 2 条
```

broker 认为「已投递 = 已消费」，直接从队列删掉。消费者崩溃时，m1、m2 既不在队列里也不在消费者手里——**没有任何地方能找到它们**。

这是 RabbitMQ 里唯一会真正丢消息的消费侧配置。它只适合「丢了也无所谓」的场景（指标上报、日志采样）。

### 6.2. `noAck=false` + 手动 ack：三种结局

```text
第 1 次投递 redelivered=false deliveryTag=4
第 2 次投递 redelivered=true  deliveryTag=5
第 3 次投递 redelivered=true  deliveryTag=6
```

- `basicAck` → 从队列永久删除。
- `basicNack(requeue=true)` → 放回队列，`redelivered` 变 `true`。**放回队首**，所以会立刻再投给同一个消费者——这就是「毒消息无限循环」的来源。
- 不 ack 就断开 channel → 消息自动回队，`redelivered` 也变 `true`。

```text
断开前：messageCount=0
channel 关闭后：messageCount=1（回队了）
```

**注意 `redelivered` 不能用来数重试次数**：它只是一个布尔值，第三次投递和第二次一样都是 `true`。要计次得用消息头自己累加，或者用 `x-death` 头（走死信时 broker 会自动维护）。

## 7. 第二道闸：发布者确认

### 7.1. `basicPublish` 没有返回值

队列上限 3 条、溢出策略 `reject-publish`，连发 5 条：

```text
普通 channel（x-max-length=3，发 5 条）：
  m0 -> basicPublish 返回（无返回值，无法得知是否被拒）
  ...
  队列实际深度=3
```

5 条全「发成功」，实际只进 3 条。**丢的那 2 条没有任何痕迹**——不在队列、不在死信、broker 也不报错。

### 7.2. confirm channel 才知道真相

```java
// 作用：开启 confirm 模式，broker 会逐条（或批量）回报 ack / nack
Channel confirm = conn.createChannel();
confirm.confirmSelect();
confirm.addConfirmListener(
    (tag, multiple) -> { /* broker 已落盘 */ },
    (tag, multiple) -> { /* broker 拒绝 */ });
```

```text
confirm channel（同样 5 条）：
  被 broker 拒绝（nack）: 2 条 [tag4, tag5]
  队列实际深度=3
```

同一批消息，普通 channel 说「都发了」，confirm channel 精确指出**后 2 条被拒**。

### 7.3. 代价：逐条等是 24 倍

2000 条持久化消息：

```text
普通 channel（不等确认）: 124ms
confirm 批量 + waitForConfirmsOrDie: 149ms
confirm 逐条同步（200 条）: 299ms -> 折算 2000 条约 2990ms
```

结论很干脆：**要 confirm 就用批量**（发完一批再 `waitForConfirmsOrDie`），代价只有 20%；逐条同步等是 24 倍慢，等于把异步消息队列用成了同步 RPC。

## 8. 第三道闸：持久化与重复投递

### 8.1. 持久化要三处都设

1. 队列 `durable=true`（`queueDeclare` 第二个参数）。
2. 消息 `deliveryMode=2`（`MessageProperties.PERSISTENT_TEXT_PLAIN`）。
3. **exchange 也要 `durable=true`**——否则 broker 重启后 exchange 没了，队列还在但消息进不来。

少任何一处，重启就丢对应部分。

### 8.2. at-least-once 的真实代价

「处理完了但没来得及 ack 就崩」——这是分布式系统里最常见的失败形态：

```text
[worker-1] 记账完成，然后崩溃（不 ack）
崩溃后：账本 1 条，队列 1 条
[worker-2] 再次记账（redelivered=true）
最终账本 2 条，扣款合计 198 元（期望 99）
```

RabbitMQ 保证的是 **at-least-once**（至少一次），不保证 exactly-once。**所以消费端必须幂等**：按业务主键去重，或者用「处理 + ack」放在同一个事务里（事务性发件箱 / 本地消息表）。

这条和之前那篇 [Agent 重试会把钱扣两次](/2026/11/agent-tool-idempotency/) 是同一个结论的两面：那边是 tool 调用，这边是消息消费。

## 9. 第四道闸：死信队列

### 9.1. 三个触发条件

```text
TTL: 300ms 时主队列=1
TTL: 800ms 时主队列=0 死信队列=1
收到 rejected，nack(requeue=false)
nack 后死信队列=1
```

消息进入死信的三种情况：

1. **TTL 过期**（`x-message-ttl`）。
2. **被 `nack(requeue=false)` 拒绝**。
3. **队列超长被挤出**（`x-max-length` + 默认 `x-overflow=drop-head`）。

### 9.2. 一个反直觉的例外：`reject-publish` 不进死信

```text
溢出: 主队列=3 死信队列=0（0 说明溢出不走死信）
```

`x-overflow: reject-publish` 时，溢出的消息在**发布阶段就被拒**，根本没入队，自然没有「死信」可言。配了 DLX 就以为万无一失的人会在这里翻车——这类消息只能靠 publisher confirm 发现。

### 9.3. 延迟重试：TTL 队列 + 双向死信

RabbitMQ 没有原生的「延迟 N 秒再投」。标准做法是两个队列互相死信：

```java
// 作用：主队列失败 -> 延迟队列（TTL 1s）-> 回主队列，形成退避重试
ch.queueDeclare("r-main", true, false, false, Map.of(
    "x-dead-letter-exchange", "r-x", "x-dead-letter-routing-key", "r-delay"));
ch.queueDeclare("r-delay", true, false, false, Map.of(
    "x-dead-letter-exchange", "r-x", "x-dead-letter-routing-key", "r-main",
    "x-message-ttl", 1000));
```

```text
第 1 次尝试 @4ms redelivered=false
第 2 次尝试 @1020ms redelivered=false
第 3 次尝试 @2024ms redelivered=false
最终：主队列=0 延迟队列=0
```

注意 `redelivered` **一直是 `false`**——因为消息是「新消息」回到主队列的（经过了一次死信转投），不是原消息 requeue。这正是延迟重试比 `nack(requeue=true)` 好的地方：不会形成毒消息死循环。

缺点：TTL 队列是**队列级**的，所有消息共用一个延迟。要做「1s / 5s / 30s」多级退避，得建三个延迟队列，或者在消息头里带 `x-death` 计数后路由到不同队列。

## 10. RabbitMQ 4.x 的破坏性变更

### 10.1. transient 队列被禁，失败是连接级

```text
durable: 声明成功
transient: 失败 ShutdownSignal #method<connection.close>(reply-code=541, reply-text=INTERNAL_ERROR - Feature `transient_nonexc...
transient: 连接级失败 connection is already closed due to connection error
transient-exclusive: 声明成功
```

`durable=false` + `exclusive=false` 的组合在 3.x 完全正常，4.4 直接**踢掉整个连接**（`541 INTERNAL_ERROR`）。Java 客户端侧只看到 `ShutdownSignalException`，`getMessage()` 甚至是 `null`——要拿到原因得往下挖 `getCause()`。

从 3.x 升级的人，代码里但凡有 `queueDeclare(name, false, false, false, null)`（临时队列、测试队列最常见），升级后全部崩。

服务端日志里有明确提示：

```text
Feature `transient_nonexcl_queues` is deprecated.
To continue using this feature when it is not permitted by default, set:
    "deprecated_features.permit.transient_nonexcl_queues = true"
```

### 10.2. quorum 队列不支持优先级

```text
PRECONDITION_FAILED - invalid arg 'x-max-priority' for queue 'q-prio' in vhost '/' of queue type rabbit_quorum_queue
```

`x-queue-type: quorum` 是 4.x 推荐的队列类型（Raft 复制、更强一致性），但不支持 `x-max-priority`。需要优先级队列只能继续用 classic。

## 11. Spring AMQP 的三个默认值

用 `spring-boot-starter-amqp` 时，上面那些默认值被 Spring 又包了一层：

```text
=== A. SimpleMessageListenerContainer 的默认 prefetch
入队 50 条，队列深度=50
未设 prefetch 时一次投递未 ack = 50
队列剩余=0

=== B. 容器默认参数
acknowledgeMode = AUTO
prefetchCount = 250
concurrentConsumers = 1

=== C. publisher confirm 的开关在哪
template.isPublisherConfirmsOrReturns = false
connectionFactory.isPublisherConfirms = false
cf 设为 CORRELATED 后 isPublisherConfirms = true
```

| 项 | 默认值 | 含义 |
| --- | --- | --- |
| `acknowledgeMode` | `AUTO` | 方法正常返回就 ack，抛异常就 nack（requeue=true） |
| `prefetchCount` | **250** | 一次最多 250 条未 ack |
| `concurrentConsumers` | 1 | 单消费者 |
| publisher confirm | **关闭** | 开关在 `CachingConnectionFactory` 上，不在 `RabbitTemplate` 上 |

两个容易踩的点：

1. **`AUTO` 模式不是「自动 ack」，是「方法返回后 ack」**。方法里抛异常 → `nack(requeue=true)` → **立刻重投**，如果异常是确定性的（比如数据格式错），就是无限循环。要么配 `defaultRequeueRejected=false`，要么自己 try/catch 后 `AmqpRejectAndDontRequeueException`。
2. **`prefetchCount=250` 比原生默认的「不限」好，但对慢消费者仍然过大**。250 条 × 每条 1 秒 = 一个消费者独占 4 分钟的活，其他消费者闲着。Spring Boot 里用 `spring.rabbitmq.listener.simple.prefetch` 调小。
3. **publisher confirm 默认关闭**，要显式 `spring.rabbitmq.publisher-confirm-type=correlated`。不设的话 `RabbitTemplate.convertAndSend` 返回即成功，和原生 `basicPublish` 一样不可靠。

## 12. 常见坑

1. **`basicPublish` 无返回值**。要确认必须 `confirmSelect()` + `waitForConfirms`，且用**批量**而不是逐条。
2. **`prefetch=0` 是不限不是 1**。多消费者场景必须显式 `basicQos`。
3. **`noAck=true` 会真丢消息**，只在「丢了无所谓」时用。
4. **`nack(requeue=true)` 放回队首**，确定性失败会无限循环。用延迟队列或 `AmqpRejectAndDontRequeueException`。
5. **`redelivered` 是布尔值不是计数器**，数不了重试次数。
6. **`reject-publish` 溢出的消息不进死信**，只能靠 confirm 发现。
7. **持久化要三处都设**：队列、消息、exchange。
8. **4.4 禁止 transient 队列**，失败是连接级 541，Java 侧 `getMessage()` 为 `null`。
9. **quorum 队列不支持 `x-max-priority`**。
10. **`headers` exchange 的 binding 参数必须真的出现在消息头里**。
11. **测试时别在同一个 exchange 上挂多个 binding 验证通配**，命中会串味（我踩过）。

## 13. 重点总结

RabbitMQ 的心智模型只有一层：**消息进 exchange，binding 决定投给哪些队列，消费者 ack 决定消息何时真正消失**。四种 exchange 的差别就是 routing key 的比较方式（相等 / 忽略 / 通配 / 按头）。

可靠性是四个**互相独立**的开关，缺一个漏一类：

| 闸门 | 防的是什么 | 默认 | 代价 |
| --- | --- | --- | --- |
| 持久化（队列 + 消息 + exchange） | broker 重启丢消息 | 队列非持久 | 写盘 |
| 消费者 ack | 消费者崩溃丢消息 | 看 `noAck` 参数 | 需要幂等（会重复） |
| publisher confirm | 发布时静默丢失 | 关闭 | 批量 20%，逐条 24 倍 |
| DLX | 失败消息无处可去 | 无 | 需要额外队列 |

四个全开之后，系统仍然是 **at-least-once**——重复不可避免，幂等必须自己做。这是消息队列的物理下限，不是 RabbitMQ 的实现缺陷。

## 14. 参考

- [RabbitMQ — AMQP 0-9-1 Model Explained](https://www.rabbitmq.com/tutorials/amqp-concepts)
- [RabbitMQ — Consumer Acknowledgements and Publisher Confirms](https://www.rabbitmq.com/docs/confirms)
- [RabbitMQ — Dead Lettering](https://www.rabbitmq.com/docs/dlx)
- [RabbitMQ — Quorum Queues](https://www.rabbitmq.com/docs/quorum-queues)
- [RabbitMQ 4.0 Release Notes — Deprecated Features](https://www.rabbitmq.com/release-information)
- [Spring AMQP Reference — Message Listener Container Configuration](https://docs.spring.io/spring-amqp/reference/amqp/receiving-messages/container-config.html)
- 本机原始输出：`D:\dev-environment\odd-jobs\exp-2026-12-01\rabbit-java\out-*.log`
