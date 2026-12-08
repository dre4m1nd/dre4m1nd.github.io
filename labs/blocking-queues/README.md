# blocking-queues-lab

「阻塞队列四兄弟源码解读：LinkedBlockingQueue 的双锁，在 4P4C 下比单锁快 2.9 倍」的可复现实验代码。
配套文章：[阻塞队列四兄弟源码解读](/2026/12/blocking-queues/)。

纯 JDK，无第三方依赖，JDK 21 编译运行。

## 编译与运行

```bash
javac -encoding UTF-8 -d . BlockingQueuesLab.java

# 全部实验；也可以只跑其中一段
java -cp . BlockingQueuesLab all
java -cp . BlockingQueuesLab throughput
java -cp . BlockingQueuesLab fair
java -cp . BlockingQueuesLab handoff
java -cp . BlockingQueuesLab priority
```

## 每个模式对应哪一节

| 模式 | 文章章节 | 量什么 |
| --- | --- | --- |
| `throughput` | 3、4、5、6 | 四种队列在 1P1C / 4P4C 下的 5,000,000 条吞吐 |
| `fair` | 3 | ArrayBlockingQueue 公平 vs 非公平（2,000,000 vs 100,000 条） |
| `handoff` | 5 | SynchronousQueue 200,000 次往返交接的单次延迟 |
| `priority` | 6 | 二叉堆顺序、无界性（`capacity=1` 连续 put 100,000 次） |

## 测量前提

1. **WSL2 Ubuntu，16 逻辑核，JDK 21.0.13.1+2（Temurin）**。不是 JMH，绝对值只做横向比较。
2. 吞吐统一用 5,000,000 条，先跑 500,000 条预热；生产者和消费者用 `CountDownLatch` 同时起跑，线程启动顺序用固定种子（42）打乱。
3. 队列容量统一 1024（SynchronousQueue 无容量）；每个配置用新队列，避免残留元素。
4. 公平模式规模缩到 100,000 条：WSL 上公平锁每次交接约 38µs，200 万条要跑十几分钟。
5. `PriorityBlockingQueue` 的顺序检查用 200,000 个 `Random(7)` 生成的整数；无界性检查用初始容量 1 的队列连续 `put` 100,000 次。

## 原始输出

文章引用的完整输出在 `logs/run.txt`，由 `java -cp . BlockingQueuesLab all 2>&1 | tee logs/run.txt` 生成。
