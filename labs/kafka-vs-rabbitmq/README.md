# kafka-vs-rabbitmq-lab

「Kafka 与 RabbitMQ：同一个「发一条消息」，两个模型差在哪」的可复现实验代码。
配套文章：[Kafka 与 RabbitMQ：同一个「发一条消息」，两个模型差在哪](/2026/12/kafka-vs-rabbitmq/)。

不是框架，不是脚手架。每个 `main` 直接打印实测数字，用来验证「删除语义 vs 保留语义」派生出的差异。

## 快速开始

```bash
# RabbitMQ
docker run -d --name rabbit-lab -p 5674:5672 -p 15674:15672 rabbitmq:4-management

# Kafka 3.9.0（KRaft 单节点）
docker run -d --name kafka-lab -p 9097:9097 -p 9093:9093 \
  -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
  -e KAFKA_LISTENERS='PLAINTEXT://:9097,CONTROLLER://:9093' \
  -e KAFKA_ADVERTISED_LISTENERS='PLAINTEXT://localhost:9097' \
  -e KAFKA_INTER_BROKER_LISTENER_NAME=PLAINTEXT \
  -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER \
  -e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP='CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT' \
  -e KAFKA_CONTROLLER_QUORUM_VOTERS='1@localhost:9093' \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 \
  -e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 \
  apache/kafka:3.9.0
```

端口写在两个 `main` 的常量里（`RabbitLab.PORT = 5674`、`KafkaLab.BOOT = "127.0.0.1:9097"`），换了映射改这里。

**`advertised.listeners` 用 `localhost` 而不是 `127.0.0.1`。** 单节点 KRaft 下 broker 与 controller 同进程，写 `127.0.0.1` 时容器内工具（以及从容器网络外连的客户端）会按 advertised 地址回连 `127.0.0.1:9097`，那个端口在容器里不存在，于是 `kafka-topics.sh --list` 一直 `Timed out waiting for a node assignment`。这个坑和 controller 无关，纯粹是地址。

## 编译与运行

```bash
mvn dependency:build-classpath -Dmdep.outputFile=cp.txt
javac -encoding UTF-8 -cp "$(cat cp.txt)" -d out src/main/java/lab/*.java

# RabbitMQ 侧
java -cp "out:$(cat cp.txt)" lab.RabbitLab retention   # 消费完消息被删
java -cp "out:$(cat cp.txt)" lab.RabbitLab fanout      # 3 队列存 3 份
java -cp "out:$(cat cp.txt)" lab.RabbitLab throughput  # 发布/消费吞吐 + prefetch
java -cp "out:$(cat cp.txt)" lab.RabbitLab order       # 多消费者下的乱序

# Kafka 侧
java -cp "out:$(cat cp.txt)" lab.KafkaLab retention    # 消费不删消息、换组重读
java -cp "out:$(cat cp.txt)" lab.KafkaLab fanout       # 3 消费组读同一份 log
java -cp "out:$(cat cp.txt)" lab.KafkaLab throughput   # 攒批与吞吐
java -cp "out:$(cat cp.txt)" lab.KafkaLab order        # 分区内有序、跨分区乱序
java -cp "out:$(cat cp.txt)" lab.KafkaLab commitearly  # offset 提交早了丢消息
java -cp "out:$(cat cp.txt)" lab.KafkaLab expire       # 保留期到期，start offset 前移
java -cp "out:$(cat cp.txt)" lab.KafkaLab latency      # 限速下单条 ack 延迟
```

Windows 上把 classpath 分隔符 `:` 换成 `;`。

## 实测数据

- `logs/rabbit-results.txt`：RabbitMQ 4.4.2 四个实验，两轮原始输出。
- `logs/kafka-results.txt`：Kafka 3.9.0 七个实验的原始输出。

## 踩过的坑（都是真跑出来的）

1. **`segment.bytes` 不能小于生产端 `batch.size`**。`expire` 实验把 `segment.bytes` 设成 10240（比默认 `batch.size=16384` 小），结果 2000 条里 1752 条 send 失败，报 `RecordBatchTooLargeException: The request included message batch larger than the configured segment size on the server`。设成 65536 才正常。
2. **异步 `send` 的失败默认看不见**。本 lab 的 classpath 上 slf4j 落到 NOP 绑定，producer 的失败只打日志、不抛异常，于是「写了 2000 条」实际只落盘 189 条，数字全假。现在每条 send 都带回调计数，`flush` 后 `assertNoSendFailures` 检查，吞吐那行还额外打印 ack 数与 broker 侧条数。
3. **饱和灌 10 万条时量出的 ack 延迟不是攒批的代价**。`linger=0` 也能量到 p50 600ms，那是回调排队。要量 `linger.ms` 的真实代价得限速发（`latency` 实验：每 20ms 一条）。
4. **`retention.ms` 不生效不是配置错**。retention 只在 segment 滚动后清理，默认 `segment.bytes=1GB`，小数据量永远滚不动，必须同时调小 `segment.ms` / `segment.bytes`。
5. **Windows 原生 broker 不适合做实验环境**（历史问题，已换 Docker）。Windows 上 `deleteTopics` 因日志文件被 mmap 占用抛 `AccessDeniedException`，Kafka 把 log dir 标记 failed 后整个 broker 退出；原生安装的 `createTopics` 还会一直超时（controller 从未完成 activation）。所以代码里建 topic 一律用唯一名字（`uniq()`），不删旧 topic。
