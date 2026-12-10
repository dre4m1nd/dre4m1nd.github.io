# juc-tools-lab

「JUC 四件套实测：CountDownLatch、CyclicBarrier、Semaphore、Phaser 怎么选」的可复现实验代码。
配套文章：[JUC 四件套实测](/2026/12/juc-tools/)。

纯 JDK，无第三方依赖，JDK 21 编译运行。

## 编译与运行

```bash
javac -encoding UTF-8 -d . JucToolsLab.java

# 全部实验；也可以只跑其中一段
java -cp . JucToolsLab all
java -cp . JucToolsLab latch
java -cp . JucToolsLab barrier
java -cp . JucToolsLab semaphore
java -cp . JucToolsLab phaser
```

## 每个模式对应哪一节

| 模式 | 文章章节 | 量什么 |
| --- | --- | --- |
| `latch` | 2 | 8 线程门闩的启动偏移、总耗时、`await(timeout)`、计数为 0 时 `countDown` |
| `barrier` | 3 | 3 线程 3 轮屏障的复用、屏障动作执行次数、超时后的 broken 行为 |
| `semaphore` | 4 | 2 许可跑 8 个 200ms 任务的耗时/最大并发、`tryAcquire(timeout)`、过量 release |
| `phaser` | 5 | 3 线程 3 阶段推进、`onAdvance`、终止返回值、`arriveAndDeregister` |

## 测量前提

1. **WSL2 Ubuntu，16 逻辑核，JDK 21.0.13.1+2（Temurin）**。不是 JMH，数字只用来说明行为和量级。
2. 门闩的线程启动偏移用 `System.nanoTime()` 计算，包含调度抖动；换机器绝对值会变。
3. `Semaphore` 实验固定每个任务睡 200ms，8 个任务、2 个许可，理论总时长 4×200ms。
4. `Phaser` 的终止方式是在 `onAdvance` 里对 `phase >= 2` 返回 true；终止返回值的具体负数没有业务意义。

## 原始输出

文章引用的完整输出在 `logs/run.txt`，由 `java -cp . JucToolsLab all 2>&1 | tee logs/run.txt` 生成。
