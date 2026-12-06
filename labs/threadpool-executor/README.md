# threadpool-executor-lab

「ThreadPoolExecutor 源码解读：ctl 一个 int 管五档状态，队列决定 maxPoolSize 有没有用」的可复现实验代码。
配套文章：[ThreadPoolExecutor 源码解读](/2026/12/threadpool-executor/)。

纯 JDK，无第三方依赖，JDK 21 编译运行。

## 编译与运行

```bash
javac -encoding UTF-8 -d out src/lab/*.java

# 反射读 ctl 需要 opens（JDK 9+ 模块系统）
java --add-opens java.base/java.util.concurrent=ALL-UNNAMED -cp out lab.Ctl
java -cp out lab.Admission     # 准入顺序：core -> 队列 -> max
java -cp out lab.Lifecycle     # 空闲回收、预启动、shutdown vs shutdownNow
java -cp out lab.Interrupt     # 关闭时谁被中断
java -cp out lab.Rejection     # 四种拒绝策略
java -cp out lab.Errors        # execute/submit 的异常去向、排队尾巴
```

Windows 上 classpath 分隔符用 `;`（上面单 classpath 无影响）；Linux/macOS 用 `:`。

## 每个类的对应章节

| 类 | 文章章节 | 量什么 |
| --- | --- | --- |
| `Ctl` | 2 | `ctl` 的位布局，五档 runState 的数值与转换 |
| `Admission` | 3 | 三种队列下 poolSize/queue/rejected 的分布；`Executors` 两个工厂 |
| `Lifecycle` | 5 | 核心线程是否回收、`prestartAllCoreThreads`、两种关闭 |
| `Interrupt` | 6 | `shutdown` 与 `shutdownNow` 对运行中任务的中断次数 |
| `Rejection` | 7 | 四种 handler 的 accepted/rejected/完成数/提交阶段耗时 |
| `Errors` | 8、9 | 异常去向；无界队列下的排队尾巴 |

## 测量前提

1. **机器 16 核**，所有耗时数字都是本机量出来的，换机器绝对值会变，但**相对关系不变**（无界队列 5 倍慢这一条在 8/16/32 核上都成立，因为它只取决于线程数）。
2. **`Admission` 的批次实验用了 `CallerRunsPolicy`**。无界队列那一组如果配默认的 `AbortPolicy`，100 个任务会直接被拒掉 98 个，根本量不出耗时；换成 `CallerRuns` 才能保证「100 个都跑完」再比总时间。注意这会让提交线程也参与执行，所以那一组的耗时是上限。
3. **`Ctl` 必须加 `--add-opens`**，JDK 17 起默认不允许反射进 `java.base` 的私有字段。

## 原始输出

文章引用的原始输出分三份：

- `part2.txt` —— `Ctl` + `Admission`
- `part3.txt` —— `Lifecycle` + `Rejection` + `Errors`
- `part4.txt` —— `Lifecycle`（含 keepAlive 回落段）+ `Interrupt`
