# aqs-reentrantlock-lab

「AQS 源码解读：JDK 21 重写了 CLH 队列，公平锁比非公平慢 6132 倍」的可复现实验代码。
配套文章：[AQS 源码解读](/2026/12/aqs-reentrantlock/)。

纯 JDK，无第三方依赖，JDK 21 编译运行。

## 编译与运行

```bash
javac -encoding UTF-8 -d . AqsLab.java

# 全部实验；也可以只跑其中一段
java -cp . AqsLab all
java -cp . AqsLab fairness
java -cp . AqsLab timeout
java -cp . AqsLab interrupt
java -cp . AqsLab condition
java -cp . AqsLab reentrancy
```

Windows 上路径分隔符不同时，`-cp .` 仍然适用；只在有多个 classpath 时才需要 `;`。

## 每个模式对应哪一节

| 模式 | 文章章节 | 量什么 |
| --- | --- | --- |
| `fairness` | 3、4 | 非公平 8×200 万次自增 vs 公平 8×20 万次；长临界区（10 万次 `sqrt`）下的差距 |
| `timeout` | 5 | 持锁 2s 时 `tryLock()` 与 `tryLock(500ms)` 的返回时刻 |
| `interrupt` | 5 | `lockInterruptibly` 的响应时延；`synchronized` 在中断后仍等待的时长 |
| `condition` | 6 | 3 个等待者下 `signal()` 与 `signalAll()` 的唤醒数量 |
| `reentrancy` | 5 | `holdCount`、`queueLength`、释放到 0 的状态，以及空 `unlock()` 的异常 |

## 测量前提

1. **WSL2 Ubuntu，16 逻辑核，JDK 21.0.13.1+2（Temurin）**。公平锁每次交接约 38µs，明显受虚拟化调度影响；绝对值换机器会变，倍数关系（三个数量级）不变。
2. **公平锁的规模刻意缩小到 1/10**（每线程 20 万次）。按 1600 万次跑，单轮要十分钟以上；比较的是 `ops/s`，不是总耗时。
3. **不是 JMH**。每个配置先预热（非公平 20 万次、公平 2 万次），再跑两轮，表里用第二轮；没有做死代码消除、GC 控制。
4. 长临界区用 10 万次 `Math.sqrt` 模拟约 0.25ms 的计算，目的是让交接成本被摊薄。

## 原始输出

文章引用的完整输出在 `logs/run.txt`，由 `java -cp . AqsLab all 2>&1 | tee logs/run.txt` 生成。
