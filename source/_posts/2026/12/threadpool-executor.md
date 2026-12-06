---
title: ThreadPoolExecutor 源码解读：ctl 一个 int 管五档状态，队列决定 maxPoolSize 有没有用
date: 2026-12-06 13:12:41
description: 读 JDK 21 的 ThreadPoolExecutor，把四件事量出来：ctl 一个 int 同时装 runState 与 workerCount（实测 -536870912 是 RUNNING/0，shutdown 后变 2，shutdownNow 停在 536870913 即 STOP/1）；execute 的准入顺序是 core → 队列 → max，所以无界队列下 maxPoolSize 永远用不上（core=2/max=10 提交 100 个任务，线程数只到 2，耗时 5435ms；换 ArrayBlockingQueue(8) 同一份代码 1091ms）；核心线程默认不回收，keepAlive 只砍超出 core 的部分；shutdown 与 shutdownNow 对排队任务的处理是「跑完 5 个」和「一个都不跑」，且只有后者会中断正在执行的任务。另外补上四种拒绝策略的真实差异和 execute/submit 两条异常路径。
categories:
  - 技术
tags:
  - ThreadPoolExecutor
  - Java
  - 源码解读
cover: /img/2026/12/threadpool-executor.jpg
---

> 线程池最反直觉的一条：**你设的 `maxPoolSize` 很可能一次都没生效过**。`execute()` 的准入顺序是先塞 core 线程、塞不进再进队列、队列满了才扩到 max，而 `Executors.newFixedThreadPool` 给的是无界队列——队列永远塞得进，于是线程数永远停在 core。
>
> 这篇把 JDK 21 的 `ThreadPoolExecutor` 拆成四块，每块都有本机实测：`ctl` 的状态打包、准入顺序与队列、`Worker` 的空闲与关闭、拒绝策略与异常去向。机器 16 核，JDK 21.0.12.1。

## 1. 结论先行

| 机制 | 源码里的做法 | 实测（16 核 / JDK 21） |
| --- | --- | --- |
| 状态与线程数 | `ctl` 一个 `AtomicInteger`：高 3 位 runState，低 29 位 workerCount | 新建 `-536870912`（RUNNING, 0）→ 跑 2 个 `-536870910`（wc=2）→ `shutdown` 后 `2`（SHUTDOWN, 2） |
| 准入顺序 | core → 队列 → max → 拒绝 | core=2/max=10/无界队列：线程只到 2、排队 98、零拒绝 |
| `maxPoolSize` | 只在队列满时才用得上 | 同一份代码换 `ArrayBlockingQueue(8)`：线程到 10，100 个任务 5435ms → 1091ms |
| 空闲回收 | 核心线程默认不超时，`keepAlive` 只作用于超出 core 的线程 | 空闲 2.5s 后 poolSize 仍 4；`allowCoreThreadTimeOut(true)` 才归 0 |
| 关闭 | `shutdown` 跑完队列；`shutdownNow` 清空队列并中断 | 同样排 5 个任务：前者完成 5 个，后者完成 **0** 个 |
| 拒绝策略 | 四种，Abort 默认 | Abort 拒 3；CallerRuns 全接但提交阶段被拖 216ms；Discard/DiscardOldest 都静默丢 3 个 |
| 任务异常 | `execute` 交给线程的 handler，`submit` 塞进 `Future` | `execute` 抛的 handler 收到 1 次；`submit` 抛的必须 `get()` 才拿得到 |

三句话：

1. **`ctl` 是状态机**：五档 runState 单调递增，和 workerCount 挤进一个 int，一次 CAS 同时改两件事。
2. **队列类型决定线程池的真实形状**。无界队列 = 固定 core 个线程；`SynchronousQueue` = 直接扩到 max；有界队列 = 中间态，满了就拒绝。
3. **关闭有两种语义，别混用**。`shutdown` 是「不再接新活，手上的干完」；`shutdownNow` 是「手上的也别干了，队列里的丢掉」。

## 2. `ctl`：一个 int 装五档状态 + 线程数

源码注释写得很直白（`ThreadPoolExecutor.java` 第 330 行起）：

```java
/**
 * The main pool control state, ctl, is an atomic integer packing
 * two conceptual fields
 *   workerCount, indicating the effective number of threads
 *   runState,    indicating whether running, shutting down etc
 * ...
 * In order to pack them into one int, we limit workerCount to
 * (2^29)-1 (about 500 million) threads rather than (2^31)-1 ...
 */
private final AtomicInteger ctl = new AtomicInteger(ctlOf(RUNNING, 0));
private static final int COUNT_BITS = Integer.SIZE - 3;      // 29
private static final int COUNT_MASK = (1 << COUNT_BITS) - 1; // 低 29 位全 1

private static final int RUNNING    = -1 << COUNT_BITS;
private static final int SHUTDOWN   =  0 << COUNT_BITS;
private static final int STOP       =  1 << COUNT_BITS;
private static final int TIDYING    =  2 << COUNT_BITS;
private static final int TERMINATED =  3 << COUNT_BITS;

// 作用：拆包与打包，都是纯位运算，不需要锁
private static int runStateOf(int c)     { return c & ~COUNT_MASK; }
private static int workerCountOf(int c)  { return c & COUNT_MASK; }
private static int ctlOf(int rs, int wc) { return rs | wc; }
```

`RUNNING` 是 `-1 << 29`，最高位为 1，所以它是**负数**；后面四档依次是 `0`、`1<<29`、`2<<29`、`3<<29`，都是正数。于是「状态是否至少到了 SHUTDOWN」这种判断可以直接写成整数比较：

```java
// 作用：因为 RUNNING 是负数、其余非负，整数比较就等于状态比较
private static boolean isRunning(int c) { return c < SHUTDOWN; }
```

反射读出来（需要 `--add-opens java.base/java.util.concurrent=ALL-UNNAMED`）：

```
=== ctl：一个 int 装两种字段（COUNT_BITS=29）
  RUNNING=-536870912 SHUTDOWN=0 STOP=536870912 TIDYING=1073741824 TERMINATED=1610612736
  新建           ctl=-536870912   runState=RUNNING(7) workerCount=0
  2 个在跑        ctl=-536870910   runState=RUNNING(7) workerCount=2
  shutdown     ctl=2            runState=SHUTDOWN(0) workerCount=2
  任务结束         ctl=1610612736   runState=TERMINATED(3) workerCount=0
  shutdownNow  ctl=536870913    runState=STOP(1) workerCount=1
```

几个能直接对上号的点：

- **新建时 `workerCount=0`**：线程池创建不等于创建线程，核心线程是**第一次提交任务时**才 lazy 创建的。
- **`shutdown` 时 `workerCount` 还是 2**：`shutdown()` 只改状态，正在跑的任务不打断（后面第 6 节量了「中断次数 = 0」）。
- **`shutdownNow` 停在 `STOP(1)`**：`ctl=536870913`，低 29 位是 1，那 1 个 worker 还没来得及退出——`shutdownNow` 只是发中断，不等待。
- **`TERMINATED` 一定是 `ctl = 1610612736`，低位为 0**：状态机走到 `TIDYING` 时把 workerCount 清零再 CAS，所以终态的形状是固定的。

五档状态之间的转换只有四条边：

```
RUNNING ──shutdown()──▶ SHUTDOWN ──队列空 && 无线程──▶ TIDYING ──▶ TERMINATED
   │                        │                              ▲
   └──shutdownNow()──▶ STOP ─┴──无线程─────────────────────┘
```

## 3. 准入顺序：core → 队列 → max

这是全篇最值得记的一段。`execute()` 只有三步（第 1339 行）：

```java
public void execute(Runnable command) {
    int c = ctl.get();
    // 第 1 步：线程数还没到 core，直接开新线程，任务就是它的第一个活
    if (workerCountOf(c) < corePoolSize) {
        if (addWorker(command, true))
            return;
        c = ctl.get();
    }
    // 第 2 步：核心满了，先入队；入队成功还要复查一次状态
    if (isRunning(c) && workQueue.offer(command)) {
        int recheck = ctl.get();
        // 作用：入队和池关闭存在竞态，入队后必须重新读状态，必要时把任务撤回来
        if (! isRunning(recheck) && remove(command))
            reject(command);
        // 作用：队列有活但一个线程都没有（核心线程被回收过），补一个非核心线程
        else if (workerCountOf(recheck) == 0)
            addWorker(null, false);
    }
    // 第 3 步：队列满了，才尝试扩到 max；扩不上去就拒绝
    else if (!addWorker(command, false))
        reject(command);
}
```

注意第 2 步的位置：**入队优先于扩容**。所以「队列塞得下」这件事直接封死了 `maxPoolSize` 的用武之地。

同一份构造参数 `core=2, max=10`，只换队列，提交 100 个 300ms 的任务：

```
=== 准入顺序：core -> 队列 -> max（提交 100 个 300ms 任务）
  LinkedBlockingQueue 无界   core=2 max=10 -> poolSize=2  queue=98  accepted=100 rejected=0
  ArrayBlockingQueue(10)   core=2 max=10 -> poolSize=10 queue=10  accepted=20  rejected=80
  SynchronousQueue         core=2 max=10 -> poolSize=10 queue=0   accepted=10  rejected=90
  LinkedBlockingQueue 无界   core=4 max=4 -> poolSize=4  queue=96  accepted=100 rejected=0
```

三种队列，三种完全不同的线程池：

| 队列 | 行为 | 线程数 | 结果 |
| --- | --- | --- | --- |
| `LinkedBlockingQueue`（无界） | 永远塞得进 | 停在 core | 100 个全收，98 个排队，`max` 无效 |
| `ArrayBlockingQueue(10)` | 塞满才扩容 | 扩到 max | 收 20 个，拒 80 个 |
| `SynchronousQueue`（容量 0） | 塞不进，直接扩容 | 扩到 max | 收 10 个，拒 90 个 |

差别不是数字上的，是**耗时**上的。同样 100 个 100ms 任务、同样 `core=2 max=10`：

```
=== 同一个 maxPoolSize=10，队列容量决定实际线程数（100 个 100ms 任务，理论 1000ms）
  无界队列                   core=2 max=10 -> 5435ms（峰值线程 2）
  ArrayBlockingQueue(8)  core=2 max=10 -> 1091ms（峰值线程 10）
```

5.4 秒 vs 1.1 秒，差 5 倍。**同一行 `new ThreadPoolExecutor(2, 10, ...)`，只因为队列换了一个类。** 这就是「线程池调优」里 90% 的问题所在：大家在调 `maxPoolSize`，而实际生效的是队列容量。

再看 `Executors` 的两个工厂，提交 1000 个 1 秒的任务：

```
=== Executors 的两个工厂（提交 1000 个 1s 任务）
  newCachedThreadPool  poolSize=1000 queue=0   core=0 keepAlive=60s
  newFixedThreadPool(4) poolSize=4    queue=996 core=max=4
```

- **`newFixedThreadPool(4)`**：`core = max = 4` + 无界队列。线程数锁死 4，剩下 996 个在堆里排队。**队列无界 = 可以把堆撑爆**，这是它被写进《阿里巴巴 Java 开发手册》的原因。
- **`newCachedThreadPool()`**：`core=0, max=Integer.MAX_VALUE, SynchronousQueue, keepAlive=60s`。1000 个任务 = 1000 个线程，一个都不排。反过来，任务无限涌进来就是无限建线程，直到 `unable to create native thread`。

## 4. `Worker`：线程和锁是同一个对象

每个工作线程不是裸 `Thread`，而是一个 `Worker`——**它既是 `Runnable`，又是 `AbstractQueuedSynchronizer`**：

```java
private final class Worker extends AbstractQueuedSynchronizer implements Runnable {
    final Thread thread;
    Runnable firstTask;

    Worker(Runnable firstTask) {
        // 作用：初始状态 -1，表示「还没开始跑任务」，此时不允许被中断
        setState(-1);
        this.firstTask = firstTask;
        this.thread = getThreadFactory().newThread(this);
    }

    public void run() { runWorker(this); }

    // 作用：不可重入的独占锁，0 未持有、1 持有
    protected boolean tryAcquire(int unused) {
        if (compareAndSetState(0, 1)) { setExclusiveOwnerThread(Thread.currentThread()); return true; }
        return false;
    }
    protected boolean tryRelease(int unused) { setExclusiveOwnerThread(null); setState(0); return true; }
}
```

为什么不用 `ReentrantLock`？注释里写了：**要的是不可重入**。`ReentrantLock` 可重入，意味着任务里调用 `setCorePoolSize()` 这类池控制方法时还能再拿一次锁，某些路径会自锁；用 AQS 手写一把 `CAS 0→1` 的锁，天然不可重入。

这把锁的实际用途只有一个：**区分「正在跑任务」和「正在等任务」**。`runWorker` 的循环：

```java
final void runWorker(Worker w) {
    Runnable task = w.firstTask;
    w.firstTask = null;
    w.unlock(); // 作用：解锁，允许被中断——从这一刻起线程才「可中断」
    boolean completedAbruptly = true;
    try {
        while (task != null || (task = getTask()) != null) {
            w.lock();   // 作用：跑任务期间持锁，shutdown 的 interruptIdleWorkers 就会跳过它
            try {
                beforeExecute(wt, task);
                try {
                    task.run();
                    afterExecute(task, null);
                } catch (Throwable ex) {
                    afterExecute(task, ex);
                    throw ex;   // 作用：任务异常重新抛出，线程随之死亡并被替换
                }
            } finally {
                task = null;
                w.completedTasks++;
                w.unlock();
            }
        }
        completedAbruptly = false;
    } finally {
        processWorkerExit(w, completedAbruptly);
    }
}
```

于是 `shutdown()` 里的 `interruptIdleWorkers()` 只需要对每个 worker 做 `tryLock()`：**能拿到锁的就是空闲的（正阻塞在队列上），拿不到的就是正在跑任务，不动它。**

`getTask()` 决定了一个 worker 是继续活着还是退出：

```java
private Runnable getTask() {
    boolean timedOut = false;
    for (;;) {
        int c = ctl.get();
        // 作用：已经是 SHUTDOWN 且队列空（或已 STOP），这个 worker 该退出了
        if (runStateAtLeast(c, SHUTDOWN) && (runStateAtLeast(c, STOP) || workQueue.isEmpty())) {
            decrementWorkerCount();
            return null;
        }
        int wc = workerCountOf(c);
        // 作用：只有「超出 core」或「开了核心超时」的线程才计时
        boolean timed = allowCoreThreadTimeOut || wc > corePoolSize;
        if ((wc > maximumPoolSize || (timed && timedOut)) && (wc > 1 || workQueue.isEmpty())) {
            if (compareAndDecrementWorkerCount(c)) return null;
            continue;
        }
        try {
            // 作用：计时线程用 poll（带超时），核心线程用 take（永久阻塞）
            Runnable r = timed ? workQueue.poll(keepAliveTime, TimeUnit.NANOSECONDS) : workQueue.take();
            if (r != null) return r;
            timedOut = true;
        } catch (InterruptedException retry) {
            timedOut = false;   // 作用：被 shutdown 唤醒时不清状态，回到循环顶部重新判断
        }
    }
}
```

`take()` 与 `poll(timeout)` 的分叉，就是「核心线程不回收」的全部实现。

## 5. 空闲回收：`keepAlive` 只砍 core 以外的部分

默认行为（core=4，keepAlive=1s，空闲 2.5s）：

```
=== 空闲回收（core=4，keepAlive=1s，空闲 2.5s）
  默认                 poolSize=4（核心线程不回收）
  allowCoreThreadTimeOut(true) poolSize=0
```

想让核心线程也超时，得显式打开，而且 `keepAlive` 必须大于 0，否则直接抛：

```java
public void allowCoreThreadTimeOut(boolean value) {
    // 作用：keepAlive=0 时打开会「刚创建就超时、无限重建」，所以直接拒绝
    if (value && keepAliveTime <= 0)
        throw new IllegalArgumentException("Core threads must have nonzero keep alive times");
    ...
}
```

超出 core 的那部分本来就会回收（core=2, max=4, `SynchronousQueue`）：

```
=== keepAlive 只作用于超出 core 的线程（core=2 max=4）
  4 个任务在跑         poolSize=4
  空闲 2s 后           poolSize=2（回落到 core）
```

还有一条容易被当成 bug 的：**创建线程池不创建线程**。

```
=== 预启动（提交任务前 poolSize 是否为 0）
  刚创建               poolSize=0
  prestartAllCoreThreads poolSize=4
```

对延迟敏感的服务（比如第一批请求就要扛满并发），可以在启动时 `prestartAllCoreThreads()`，把建线程的成本挪到启动阶段。

## 6. 关闭：`shutdown` 跑完队列，`shutdownNow` 全丢

两个方法的源码差异就三行：

```java
public void shutdown() {
    advanceRunState(SHUTDOWN);   // 状态 → SHUTDOWN
    interruptIdleWorkers();      // 只打断空闲线程
    onShutdown();
    tryTerminate();
}

public List<Runnable> shutdownNow() {
    advanceRunState(STOP);       // 状态 → STOP
    interruptWorkers();          // 连正在跑的一起打断
    tasks = drainQueue();        // 队列整个倒出来，作为返回值给你
    tryTerminate();
    return tasks;
}
```

实测（1 线程，先提交 5 个 200ms 任务，再关闭）：

```
=== shutdown vs shutdownNow（1 线程，队列里排 5 个 200ms 任务）
  shutdown     提交 5 个 -> 完成 5 个，queue=0
  shutdownNow  提交 5 个 -> 完成 0 个，queue=0
```

`shutdown` 一个不少跑完；`shutdownNow` 连正在跑的那一个都被中断了（`Thread.sleep` 抛 `InterruptedException`，任务直接结束），队列里 4 个被 `drainQueue()` 取走——**返回值里就是那 4 个没跑的任务，不接就是丢了**。

中断的边界也很清楚：

```
=== 关闭时谁被中断（1 线程 + 1 个正在跑的长任务）
  shutdown     运行中任务被中断次数=0，池已终止=true
  shutdownNow  运行中任务被中断次数=1，池已终止=true
```

而空闲线程必须被唤醒，否则 `shutdown` 后线程永远卡在 `take()`：

```
=== 空闲线程会被唤醒（4 线程全空闲，shutdown 后多久终止）
  4 个空闲线程 shutdown -> 终止耗时 0ms（全部阻塞在 workQueue.take()）
```

唤醒靠的是 `tryTerminate()` 里的这一句——**每退出一个 worker 就再叫醒一个**，逐个传递，直到全部退出：

```java
final void tryTerminate() {
    int c = ctl.get();
    if (isRunning(c) || runStateAtLeast(c, TIDYING) || (runStateLessThan(c, STOP) && !workQueue.isEmpty()))
        return;
    if (workerCountOf(c) != 0) {
        // 作用：还有别的 worker，就叫醒其中一个，让它也走一遍退出流程（链式唤醒）
        interruptIdleWorkers(ONLY_ONE);
        return;
    }
    if (ctl.compareAndSet(c, ctlOf(TIDYING, 0))) {
        try { terminated(); }               // 钩子：子类可覆写
        finally { ctl.set(ctlOf(TERMINATED, 0)); termination.signalAll(); }
    }
}
```

`shutdown` 之后的池仍然会**跑完队列**，所以 `awaitTermination` 可能等很久；生产上关闭线程池要配超时，超时后再 `shutdownNow`，这是两段式关闭的标准写法。

## 7. 拒绝策略：四种，三种会丢任务

池配成 `core=max=1` + `ArrayBlockingQueue(2)`，连提 6 个 100ms 任务，把四种 handler 各跑一遍：

```
=== 四种拒绝策略（core=max=1，ArrayBlockingQueue(2)，提交 6 个 100ms 任务）
  AbortPolicy          accepted=3 rejected=3 完成=3 提交阶段=1ms
  CallerRunsPolicy     accepted=6 rejected=0 完成=6 提交阶段=216ms
  DiscardPolicy        accepted=6 rejected=3 完成=3 提交阶段=0ms
  DiscardOldestPolicy  accepted=6 rejected=3 完成=3 提交阶段=0ms
```

| 策略 | 谁执行被拒的任务 | 提交方感知 | 风险 |
| --- | --- | --- | --- |
| `AbortPolicy`（默认） | 不执行 | 抛 `RejectedExecutionException` | 调用方不捕获就丢任务 + 丢异常 |
| `CallerRunsPolicy` | **提交线程自己跑** | 提交调用被阻塞 | 天然反压，但会拖慢调用方（实测 216ms） |
| `DiscardPolicy` | 直接丢弃 | 完全静默 | 任务凭空消失，日志里什么都没有 |
| `DiscardOldestPolicy` | 挤掉队头再入队 | 完全静默 | 丢的是**最早排队的那个**，通常是最该先跑的 |

两个容易看错的点：

1. **`accepted=6` 不等于「6 个都跑了」**。`Discard*` 两个策略下 `execute()` 正常返回、不抛异常，所以调用方会以为提交成功——实际只跑了 3 个。这类丢任务线上极难查。
2. **`CallerRunsPolicy` 的代价是提交方被拖住**。测试里提交阶段从 1ms 变成 216ms，因为主线程亲自跑了 3 个任务。放在 Web 请求线程里，就是**请求线程被池子的活占住**，反压是有了，但可能把上游一起拖垮。

自定义 handler 很常见的一种写法是「阻塞提交，直到队列有空位」，本质是把 `CallerRuns` 的阻塞换成 `put`：

```java
// 作用：队列满时阻塞提交线程，而不是丢任务或自己跑——反压但不动用调用方线程
RejectedExecutionHandler blockWhenFull = (r, e) -> {
    try { e.getQueue().put(r); }
    catch (InterruptedException ie) { Thread.currentThread().interrupt(); }
};
```

## 8. 任务抛异常：`execute` 和 `submit` 是两条路

```
=== 任务抛异常：execute 进 UncaughtExceptionHandler，submit 只进 Future
  UncaughtExceptionHandler 收到: java.lang.IllegalStateException: execute 抛的
  handler 被调用 1 次；submit 的 Future.isDone=true
  只有 f.get() 才拿得到: java.lang.IllegalStateException: submit 抛的
```

原因在 `submit()` 的实现：它把任务包成 `FutureTask`，异常被 `FutureTask.run()` 捕获后存进 `outcome`，**不会往外抛**。`runWorker` 里那句 `throw ex` 拿到的是 `null` 异常，所以线程的 handler 永远收不到。

后果：`pool.submit(() -> { throw new RuntimeException(); })` 这种写法，**不调 `get()` 就永远不知道出过错**，线程也不会死（`FutureTask` 自己吞了），池子看起来一切正常。

排查这类问题的两个办法：

- 统一用 `execute()`，异常至少能到 `Thread.setUncaughtExceptionHandler`（要自定义 `ThreadFactory` 设置）。
- 或者覆写 `afterExecute(Runnable r, Throwable t)`，从 `Future` 里把异常捞出来打日志。

## 9. 排队尾巴：无界队列的延迟是怎么长出来的

2 线程跑 40 个 100ms 任务：

```
=== 排队尾巴（2 线程，40 个 100ms 任务，无界队列）
  第 1 个完成于 107ms，第 3 个 215ms，第 40 个 2177ms（理论 2000ms）
```

第 3 个任务明明只要 100ms，却等到 215ms——它在等前两个占着线程。**排队时间 = 前面所有任务的总耗时 / 线程数**，与任务本身的耗时无关。

这解释了为什么「接口平时 20ms，压测 p99 突然 2 秒」：不是接口变慢了，是队列变长了。线程池的 `getQueue().size()` 是最该监控的指标之一，比 `poolSize` 有用得多。

## 10. 三个设计取舍

**1. 状态和计数挤进一个 int。** 和 `ConcurrentHashMap.sizeCtl` 是同一套路：把「状态」和「数量」打包，一次 CAS 同时改两件事。代价是 workerCount 上限被压到 2^29-1，注释里也承认「真不够用就换 `AtomicLong`」——但 5 亿线程这个上限，实际上永远不会撞到。

**2. `Worker` 用 AQS 而不是 `ReentrantLock`。** 要的是**不可重入**：任务里调 `setCorePoolSize()` 不应该能再拿一次锁。顺带得到 `tryLock()` 这个「是否空闲」的判定，`shutdown` 的「只中断空闲线程」就靠它。

**3. 队列优先于扩容。** 这个选择让 `ThreadPoolExecutor` 能同时表达两种池：无界队列 = 固定线程数（省资源，靠排队），有界队列 = 弹性线程数（靠扩容，满则拒）。代价是**参数之间互相隐式影响**，`maxPoolSize` 是否生效取决于队列实现——这就是各种「线程池最佳实践」互相打架的根源。

## 11. 常见误区

1. **「`newFixedThreadPool(n)` 就是 n 个线程的池」**。线程数是 n，但队列无界，任务堆积会把堆撑爆。要限流必须自己 `new ThreadPoolExecutor` 并给有界队列。
2. **「`maxPoolSize` 设大点就能扛更多并发」**。无界队列下它一次都不生效（实测线程数停在 2）。
3. **「`keepAliveTime` 管所有线程」**。默认只管超出 core 的线程；核心线程要 `allowCoreThreadTimeOut(true)`。
4. **「`shutdown()` 会等任务跑完再返回」**。它只是把状态改成 SHUTDOWN，**不等待**。要等就 `awaitTermination`。
5. **「`shutdownNow()` 会等正在跑的任务结束」**。不会，它发中断后立刻返回，还在跑的任务可能根本没响应中断。
6. **「`submit()` 和 `execute()` 只是返回值不同」**。异常去向完全不同，`submit` 的异常只有 `Future.get()` 才看得见。
7. **「`getActiveCount()` 是准确的」**。它是遍历 `workers` 数出来的估计值，高并发下会抖动。
8. **「线程池创建后线程就在那儿等着」**。核心线程 lazy 创建，第一个任务来了才建；要提前建用 `prestartAllCoreThreads()`。

## 12. 重点总结

1. **`ctl` 一个 int 装五档 runState + 29 位 workerCount**，`RUNNING` 是负数所以状态比较就是整数比较；终态 `ctl` 固定为 `1610612736`。
2. **准入顺序 core → 队列 → max**。队列能不能塞下，决定了 `maxPoolSize` 是否存在。同一份构造参数换队列，100 个任务的耗时从 5435ms 变成 1091ms。
3. **`Worker` 是「线程 + 不可重入锁」同一个对象**，锁的持有状态就是「是否在跑任务」，`shutdown` 据此只打断空闲线程。
4. **`keepAlive` 默认只回收超出 core 的线程**；核心线程要显式开超时，且 `keepAlive` 必须 > 0。
5. **`shutdown` 跑完队列（实测 5/5），`shutdownNow` 全丢（实测 0/5）并中断在跑的任务**；`shutdownNow` 的返回值就是被丢弃的任务列表。
6. **四种拒绝策略里三种会丢任务**，`Discard*` 还是静默丢；`CallerRuns` 不丢但会把提交线程拖住。
7. **`submit` 的异常只在 `Future` 里**，不 `get()` 就永远发现不了；要全局兜底用 `execute` + `UncaughtExceptionHandler` 或覆写 `afterExecute`。
8. **排队时间是延迟的真正来源**：2 线程 40 个 100ms 任务，最后一个等到 2177ms。监控 `queue.size()` 比监控 `poolSize` 有用。

## 13. 参考

- JDK 21 源码：`java.base/java/util/concurrent/ThreadPoolExecutor.java`（本机 `$JAVA_HOME/lib/src.zip`）
- 实验代码：[labs/threadpool-executor](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/threadpool-executor)
- 本站：[ConcurrentHashMap 源码解读：一个 int 字段装下了三种状态](/2026/12/concurrenthashmap/)
- 本站：[Java 四种锁跑了一遍：synchronized、ReentrantLock、StampedLock、读写锁](/2026/11/java-locks/)
- 本站：[Java 21 虚拟线程：它提升的是等待的并发度，不是 CPU 吞吐](/2026/11/virtual-threads/)
- [《阿里巴巴 Java 开发手册》并发处理章节](https://github.com/alibaba/p3c)（线程池禁止用 `Executors` 创建）
