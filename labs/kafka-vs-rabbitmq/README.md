# kafka-vs-rabbitmq-lab

「Kafka 与 RabbitMQ：同一个「发一条消息」，两个模型差在哪」的可复现实验代码。
配套文章：[Kafka 与 RabbitMQ：同一个「发一条消息」，两个模型差在哪](/kafka-vs-rabbitmq/)。

不是框架，不是脚手架。每个 `main` 直接打印实测数字，用来验证「删除语义 vs 保留语义」派生出的差异。

## 快速开始

```bash
# RabbitMQ（已有容器可直接复用）
docker run -d --name rabbit-seckill -p 5674:5672 -p 15674:15672 rabbitmq:4-management

# Kafka 3.9.0（KRaft 单节点）
docker run -d --name kafka-lab -p 9099:9092 \
  -e KAFKA_NODE_ID=1 -e KAFKA_PROCESS_ROLES=broker,controller \
  -e KAFKA_LISTENERS='PLAINTEXT://:9092,CONTROLLER://:9093' \
  -e KAFKA_ADVERTISED_LISTENERS='PLAINTEXT://127.0.0.1:9099' \
  -e KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER \
  -e KAFKA_LISTENER_SECURITY_PROTOCOL_MAP='CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT' \
  -e KAFKA_CONTROLLER_QUORUM_VOTERS='1@127.0.0.1:9093' \
  -e KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1 \
  -e KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1 \
  -e KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=0 \
  apache/kafka:3.9.0
```

端口写在两个 `main` 的常量里（`RabbitLab.PORT = 5674`、`KafkaLab.BOOT = "127.0.0.1:9099"`），换了映射改这里。

## 编译与运行

```bash
mvn dependency:build-classpath -Dmdep.outputFile=cp.txt
javac -encoding UTF-8 -cp "$(cat cp.txt)" -d out src/main/java/lab/*.java

# RabbitMQ 侧
java -cp "out;$(cat cp.txt)" lab.RabbitLab retention   # 消费完消息被删
java -cp "out;$(cat cp.txt)" lab.RabbitLab fanout      # 3 队列存 3 份
java -cp "out;$(cat cp.txt)" lab.RabbitLab throughput  # 发布/消费吞吐 + prefetch
java -cp "out;$(cat cp.txt)" lab.RabbitLab order       # 多消费者下的乱序

# Kafka 侧
java -cp "out;$(cat cp.txt)" lab.KafkaLab retention    # 消费不删消息、换组重读
java -cp "out;$(cat cp.txt)" lab.KafkaLab fanout       # 3 消费组读同一份 log
java -cp "out;$(cat cp.txt)" lab.KafkaLab throughput   # 攒批与吞吐
java -cp "out;$(cat cp.txt)" lab.KafkaLab order        # 分区内有序
java -cp "out;$(cat cp.txt)" lab.KafkaLab commitearly  # offset 提交早了丢消息
```

Linux/macOS 上把 classpath 分隔符 `;` 换成 `:`。

## 已知限制（重要）

`logs/kafka-results.txt` 里记了完整情况。简要说：

**RabbitMQ 侧的四个实验全部可复现，数据见 `logs/rabbit-results.txt`。**

**Kafka 侧只有 `retention` 能完整跑通。** 其余四个依赖 `AdminClient.createTopics`，在本机环境下一直超时：

- 本机 Kafka（Windows 原生 3.9.0，KRaft 单节点）：`createTopics` 报 `Timed out waiting for a node assignment`，但 `listTopics` 正常，broker 也成功注册。开 DEBUG 日志确认 **QuorumController 从未打印 controller activation**，所以不处理任何元数据变更请求。
- 官方 `apache/kafka:3.9.0` 镜像：症状相同。拆成独立的 controller 容器 + broker 容器也一样（controller 正常选举、注册已持久化，仍未激活）。
- 向不存在的 topic 发消息触发自动建 topic，同样超时。

另外两个 Windows 特有的坑，都会让 broker 直接退出：

1. **`deleteTopics` 会让整个 broker 挂掉**。日志文件被 mmap 占用，删目录抛 `AccessDeniedException`，Kafka 把 log dir 标记 failed，然后「all log dirs have failed」退出。所以代码里建 topic 一律用唯一名字，不删旧 topic。
2. **`retention.ms` 不会让小数据量的消息过期**。retention 只在 segment 滚动后清理，默认 `segment.bytes=1GB`，必须同时调小 `segment.ms`/`segment.bytes`——但调小之后删除 segment 又会撞上第 1 条（`FileSystemException: 另一个程序正在使用此文件`）。

**结论：Kafka 不适合在 Windows 上做实验环境。** 想在 Linux 上补齐这四项，用上面的 docker run 起容器，把 `KafkaLab.BOOT` 指过去即可，代码不需要改。
