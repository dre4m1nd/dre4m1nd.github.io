---
title: AQS 源码解读：JDK 21 重写了 CLH 队列，公平锁比非公平慢 6132 倍
date: 2026-12-07 21:40:00
description: 读 JDK 21.0.13.1 的 AQS：state、head/tail、WAITING/CANCELLED/COND 三个状态位，以及一个统一的 acquire 循环。实测非公平锁 160,000,000 ops/s、公平锁 26,091 ops/s（差 6132 倍），Condition.signal 从 3 个等待者里只唤醒 1 个，synchronized 在中断后仍等了 1403ms 才进临界区。
categories:
  - 技术
tags:
  - AQS
  - ReentrantLock
cover: /img/2026/12/aqs-reentrantlock.jpg
---

> 网上大多数 AQS 讲解还停在 JDK 8/17：`addWaiter`、`acquireQueued`、`shouldParkAfterFailedAcquire`、`Node.SIGNAL`。打开 JDK 21.0.13.1 的源码，这些名字一个都没有了——Doug Lea 把整个同步队列重写成了「一个 `acquire` 循环 + 三个状态位」。
>
> 这篇按 21 的源码重讲一遍，并把四件事量出来：公平锁到底慢多少（非公平 160,000,000 ops/s，公平 26,091 ops/s，差 6132 倍）；临界区拉长后差距为什么只剩 49.9%；`tryLock(500ms)` 与 `lockInterruptibly` 的真实返回时刻；`Condition.signal` 为什么能从 3 个等待者里精确唤醒 1 个。环境是 WSL2、16 逻辑核、8 个线程、JDK 21.0.13.1+2（Temurin），不是 JMH，绝对数字只做横向比较。

## 1. 结论先行

| 问题 | 源码里的做法 | 本机实测（8 线程） |
| --- | --- | --- |
| 非公平锁吞吐 | `initialTryLock` 先做一次不检查队列的 CAS，失败再进 `acquire` | 16,000,000 次自增 100ms，160,000,000 ops/s |
| 公平锁吞吐 | `initialTryLock` 先查 `hasQueuedThreads()`，`tryAcquire` 再查 `hasQueuedPredecessors()` | 1,600,000 次自增 61,324ms，26,091 ops/s，差 **6132 倍** |
| 长临界区 | 公平性的开销被临界区摊薄 | 8×200 次、每次 10 万次 `sqrt`：非公平 383ms，公平 574ms，只差 49.9% |
| `tryLock` 超时 | `tryAcquireNanos` 在 `acquire` 循环里用 `parkNanos` 等到 deadline | 持锁 2s 时 `tryLock(500ms)` 在 500ms 返回 false；`tryLock()` 立即返回 false |
| 中断响应 | `lockInterruptibly` 走 `acquire(..., interruptible=true)`，被中断返回负数后抛异常 | 200ms 时中断，200ms 抛出 `InterruptedException`；同样场景 `synchronized` 仍等了 1403ms |
| Condition 精确唤醒 | 等待节点在条件队列与同步队列之间搬移，`signal` 只搬一个 | 3 个等待者：`signal()` 唤醒 1 个，`signalAll()` 后总共 3 个 |

三句话：

1. **AQS 的核心不是「队列」两个字，而是「state + 一条能安全取消的双向链表 + park/unpark」**。子类只定义 `state` 的含义和 `tryAcquire/tryRelease`。
2. **公平与非公平的差别只在前两次 CAS 要不要看队列**；一旦进了队列，大家走同一套 `acquire` 循环。公平锁慢，不是慢在判断，而是慢在每次交接都要把线程真正挂起、再唤醒。
3. **JDK 21 的 AQS 已经没有 `SIGNAL` 了**，`WAITING/CANCELLED/COND` 三个位加上 `signalNext` 的先清位再 unpark，解决的是同一类丢唤醒问题。

## 2. JDK 21 的 AQS 只剩三个状态位

先看字段。AQS 自己只维护三样东西：一个 `volatile int state`、一个 `head`、一个 `tail`。

```java
// 同步状态：具体含义由子类决定
// ReentrantLock 用它记重入次数，Semaphore 记许可数，CountDownLatch 记剩余计数
private volatile int state;

// 等待队列的头尾；head 是一个哨兵节点，不存等待线程
private transient volatile Node head;

private transient volatile Node tail;
```

节点也不再是旧版那套 `waitStatus` 位域，而是三个常量：

```java
// 节点状态位，同时被用作参数和返回值
static final int WAITING   = 1;          // 已挂起，等待被唤醒
static final int CANCELLED = 0x80000000; // 负数，取消后由 cleanQueue 摘除
static final int COND      = 2;          // 还在 Condition 的条件队列里

abstract static class Node {
    volatile Node prev;       // 前驱，入队时通过 casTail 挂上
    volatile Node next;       // 后继，能被安全唤醒时非空
    Thread waiter;            // 入队后非空，park/unpark 的对象
    volatile int status;      // 只有 owner 能写，其他线程用原子位操作
}
```

对比旧版，变化很直接：

| JDK 8/17 的写法 | JDK 21 的写法 |
| --- | --- |
| `addWaiter` + `acquireQueued` + `shouldParkAfterFailedAcquire` 三个方法 | 合并成一个 `acquire(Node, int, boolean, boolean, boolean, long)` 循环 |
| `SIGNAL / CANCELLED / CONDITION / PROPAGATE` 四个 `waitStatus` | 只剩 `WAITING / CANCELLED / COND` |
| 释放时把前驱的 `SIGNAL` 改成 0，再判断要不要 unpark | `signalNext` 直接清掉后继的 `WAITING`，再 `unpark` |
| 取消节点靠 `cancelAcquire` 改指针 | `cancelAcquire` 标 `CANCELLED`，统一交给 `cleanQueue` 从尾部往前摘 |

`acquire` 的主循环做六件事，顺序很关键：

1. 如果当前节点已经是 `head` 的后继，或者还没入队，先试一次 `tryAcquire`；
2. 队列没初始化就 CAS 建哨兵 `head`；
3. 节点没建就新建一个 `ExclusiveNode` 或 `SharedNode`；
4. 还没入队就 `casTail` 挂到队尾；
5. 被唤醒后先自旋几次（`spins`/`postSpins` 每轮翻倍），再决定要不要继续 `park`；
6. 状态为 0 就先置 `WAITING` 再重试，避免「刚判断完要 park，信号就来了」。

释放路径则短得多：

```java
// 唤醒 head 的后继：先把 WAITING 清掉，再 unpark
// 先清位是为了避免「清位前被抢占、清位后丢失唤醒」的窗口
private static void signalNext(Node h) {
    Node s;
    if (h != null && (s = h.next) != null && s.status != 0) {
        s.getAndUnsetStatus(WAITING);
        LockSupport.unpark(s.waiter);
    }
}
```

节点取消不再由取消者自己慢慢改链，而是标一个负数 `CANCELLED`，由任意一个路过的线程调用 `cleanQueue()`，从 `tail` 往 `prev` 方向把取消节点摘掉，并在必要时唤醒新的队首后继。这样即使取消线程在任意位置挂掉，队列也不会断。

## 3. 非公平锁：两次插队机会

`ReentrantLock.lock()` 在 JDK 21 里长这样：

```java
// 先做一次不经过 AQS 队列的快速尝试，失败才进入 acquire
final void lock() {
    if (!initialTryLock())
        acquire(1);
}
```

非公平锁的 `initialTryLock` 直接 CAS，不检查有没有人在排队：

```java
// 非公平锁的第一次插队：state 从 0 抢到 1 就成功
final boolean initialTryLock() {
    Thread current = Thread.currentThread();
    if (compareAndSetState(0, 1)) {
        setExclusiveOwnerThread(current);
        return true;
    } else if (getExclusiveOwnerThread() == current) {
        // 重入：state 加一，溢出保护
        int c = getState() + 1;
        if (c < 0)
            throw new Error("Maximum lock count exceeded");
        setState(c);
        return true;
    } else {
        return false;
    }
}
```

失败后进入 `acquire(1)`，AQS 会再调一次 `tryAcquire`：

```java
// 非公平锁的第二次插队：仍然不看队列，只看 state 能不能从 0 变成 1
protected final boolean tryAcquire(int acquires) {
    if (getState() == 0 && compareAndSetState(0, acquires)) {
        setExclusiveOwnerThread(Thread.currentThread());
        return true;
    }
    return false;
}
```

所以「非公平」不是「永远不排队」，而是**新来的线程在入队前有两次抢跑机会**：第一次在 `lock()` 的快速路径，第二次在 `acquire` 循环里、真正挂起之前。两次都失败，才老老实实 `casTail` 入队。

入队之后，线程并不是立刻 `park`：它先把 `status` 置成 `WAITING`，再自旋几轮。源码里的 `postSpins` 按 `(postSpins << 1) | 1` 增长，等于 1、3、7……每次被唤醒后多给几轮自旋，减少「刚被唤醒又立刻挂起」的抖动。自旋结束才 `LockSupport.park(this)`。

这里还有一个容易忽略的点：`park` 的 blocker 参数传的是 `this`（AQS 实例），不是线程。`jstack` 里看到的 `parking to wait for <0x...> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)` 就来自这里，排查死锁时能直接告诉你等的是哪把锁。

## 4. 公平锁：慢在交接，不慢在判断

公平锁的两次尝试都多了一个条件：

```java
// 第一次：只有队列里没人等，才允许 CAS
final boolean initialTryLock() {
    Thread current = Thread.currentThread();
    int c = getState();
    if (c == 0) {
        if (!hasQueuedThreads() && compareAndSetState(0, 1)) {
            setExclusiveOwnerThread(current);
            return true;
        }
    } else if (getExclusiveOwnerThread() == current) {
        // 重入路径不受公平性影响
        if (++c < 0)
            throw new Error("Maximum lock count exceeded");
        setState(c);
        return true;
    }
    return false;
}

// 第二次：必须确认自己没有前驱，才允许抢
protected final boolean tryAcquire(int acquires) {
    if (getState() == 0 && !hasQueuedPredecessors() &&
        compareAndSetState(0, acquires)) {
        setExclusiveOwnerThread(Thread.currentThread());
        return true;
    }
    return false;
}
```

`hasQueuedPredecessors()` 就是看 `head.next` 的 `waiter` 是不是自己；读链失败时回退到 `getFirstQueuedThread()` 再确认一次。判断本身只是几次 volatile 读，很便宜。真正贵的是后面的交接：

- 公平锁释放时，`signalNext` 唤醒的是队首后继，被唤醒的线程需要重新竞争 CPU；
- 非公平锁释放时，正在运行的线程可以直接 CAS 拿到锁，被唤醒的线程醒来发现锁又没了，继续睡；
- 在 8 个线程抢一把锁、临界区只有一个 `counter++` 的负载里，非公平锁大部分时间在用户态 CAS，公平锁几乎每次都要经历一次 `park → 调度器 → unpark`。

实测把差距拉到了 6132 倍：

```text
fair=false round=1 time=126ms counter=16000000 ops/s=126,984,127
fair=false round=2 time=100ms counter=16000000 ops/s=160,000,000
fair=true  round=1 time=61597ms counter=1600000 ops/s=25,975
fair=true  round=2 time=61324ms counter=1600000 ops/s=26,091
headline: nonfair=100ms (160,000,000 ops/s) fair=61324ms (26,091 ops/s) throughput ratio=6132x
```

公平锁那一组只跑了 160 万次，因为 1600 万次按这个速度要十分钟以上。这个绝对数字明显受 WSL2 调度影响：每次交接约 38µs，接近一次完整的上下文切换。换到裸金属 Linux 会快不少，但「公平锁每次交接都要真实唤醒一个线程」这个结构性代价不变，倍数仍然是三个数量级。

把临界区从 `counter++` 换成约 0.25ms 的计算后，差距立刻缩小：

```text
== long critical section: 8 threads x 200 iters x 100,000 sqrt ==
fair=false time=383ms
fair=true  time=574ms
headline long critical: nonfair=383ms fair=574ms gap=49.9%
```

原因很简单：临界区越长，交接次数越少，`park/unpark` 的成本被真正的计算摊薄。**公平锁不是「慢锁」，它是「每次换手都要付一次调度成本的锁」**。临界区短、争用高时，这个成本会被放大；临界区长、争用低时，它就没那么显眼。

所以公平锁的适用场景是「不能让某个线程饿死」而不是「想提高吞吐」：比如按请求到达顺序分配资源、测试里需要可复现的获取顺序。要高吞吐，默认的非公平锁才是正确选择。

## 5. 可重入、超时与中断

`state` 在 `ReentrantLock` 里就是重入次数。`tryRelease` 每次减一，减到 0 才真正释放 owner：

```java
// 释放：owner 校验 → state 减 releases → 减到 0 才清 owner
protected final boolean tryRelease(int releases) {
    int c = getState() - releases;
    if (getExclusiveOwnerThread() != Thread.currentThread())
        throw new IllegalMonitorStateException();
    boolean free = (c == 0);
    if (free)
        setExclusiveOwnerThread(null);
    setState(c);
    return free;
}
```

所以同一线程 `lock()` 两次，`state` 是 2，`getHoldCount()` 返回 2；必须 `unlock()` 两次才真正释放。实测：

```text
after 2x lock(): holdCount=2 isLocked=true
queueLength=1 hasQueuedThread(waiter)=true
after 1x unlock(): holdCount=1 isLocked=true
after 2x unlock(): holdCount=0 isLocked=false
waiter acquired
unlock without lock: IllegalMonitorStateException
```

注意最后一行：没持锁就 `unlock()`，`tryRelease` 里的 owner 校验会抛 `IllegalMonitorStateException`。这也是为什么 `unlock()` 必须放在 `finally` 里——不是怕它不执行，而是怕业务代码抛异常后锁永远不释放。

超时路径走 `tryAcquireNanos`，它在 `acquire` 循环里把 `System.nanoTime()` 的 deadline 传给 `parkNanos`。持锁线程睡 2s 时，另一个线程的结果是：

```text
tryLock() immediately: ok=false elapsed=0ms
tryLock(500ms) while held: ok=false elapsed=500ms
tryLock() after release: ok=true
```

`tryLock(500ms)` 在 500ms 准时返回 false，不会多等；`tryLock()` 无参版本等价于 `tryLock(0)`，立刻失败。

中断路径更能体现 `Lock` 接口和 `synchronized` 的差别：

```text
lockInterruptibly threw InterruptedException after 200ms
interrupt delivered, waiter alive=false
synchronized entered after 1403ms (interrupt flag=true)
synchronized block released 1398ms after interrupt request
```

`lockInterruptibly` 在 200ms 时被中断，立刻抛出 `InterruptedException`；同样场景换成 `synchronized`，中断只是把线程的中断标志置为 true，线程仍然卡在 monitor 的 entry list 上，直到持锁线程 1.4s 后释放才进去。**monitor 的进入是不可中断的**，这是 `ReentrantLock` 相对 `synchronized` 最实用的能力之一。

## 6. Condition：在两条队列之间搬节点

`Condition` 不是「另一个锁」，它是挂在某个锁上的等待队列。一个 `ReentrantLock` 可以 `newCondition()` 出多个条件，用来做精确唤醒——生产者/消费者按「满」和「空」分开等，而不是所有线程挤在一个 `wait set` 里被 `notifyAll` 全部叫醒。

`await()` 的关键步骤如下：

1. 新建 `ConditionNode`，状态置成 `COND | WAITING`；
2. 把它追加到 `firstWaiter/lastWaiter` 这条单向条件队列；
3. 保存当前 `state`（重入次数），然后 `release(savedState)` 一次性释放全部重入；
4. `park` 等待，直到 `canReacquire(node)` 返回 true；
5. 用保存的 `savedState` 重新 `acquire`，恢复原来的重入次数。

源码里释放锁的地方很能说明问题：

```java
// 进入条件等待：把当前 state 全部释放，并记住它
int savedState = getState();
if (release(savedState))
    return savedState;
```

`signal()` 做的是反向搬运：

```java
// 从条件队列摘一个节点，清掉 COND 位，再挂到同步队列
private void doSignal(ConditionNode first, boolean all) {
    while (first != null) {
        ConditionNode next = first.nextWaiter;
        if ((firstWaiter = next) == null)
            lastWaiter = null;
        else
            first.nextWaiter = null;
        if ((first.getAndUnsetStatus(COND) & COND) != 0) {
            enqueue(first);
            if (!all)
                break;
        }
        first = next;
    }
}
```

`enqueue` 会把节点 `casTail` 到同步队列，之后它和普通等待者一样，等前驱释放时被 `signalNext` 唤醒。`canReacquire` 判断的是「节点是否已经和同步队列双向链接」，而不是只看状态位，这是为了避免 `enqueue` 过程中的竞态。

实测 3 个消费者在同一个 `Condition` 上 `await`：

```text
waiters on condition=3
after signal(): awake=1
after signalAll(): awake=3
```

`signal()` 只搬一个节点，所以只醒一个；`signalAll()` 把剩下的都搬过去，总共 3 个。对比 `Object.notify()`：它也是随机唤醒一个，但只有一个等待集，没法像 `Condition` 这样按条件分组。`Condition` 的价值不在「能唤醒」，而在「能只唤醒该醒的那一组」。

`await()` 必须在持锁时调用，否则 `enableWait` 里的 `isHeldExclusively()` 检查会抛 `IllegalMonitorStateException`；`signal()` 同理。这不是 API 故意刁难，而是「改条件队列」和「改同步队列」都必须在锁的保护下进行，否则节点链表会被并发改坏。

## 7. 和 synchronized 怎么选

| 需求 | synchronized | ReentrantLock |
| --- | --- | --- |
| 等待可中断 | 不支持 | `lockInterruptibly()` |
| 带超时的获取 | 不支持 | `tryLock(time, unit)` |
| 公平获取 | 不支持 | `new ReentrantLock(true)` |
| 多个条件队列 | 只有一个 wait set | `newCondition()` 任意多个 |
| 运行期诊断 | `jstack` 看 monitor | `getOwner()`、`getQueueLength()`、`hasQueuedThreads()` |
| 代码量 | 少，自动释放 | 多，必须 `finally` 解锁 |
| 无争用开销 | JVM 内置，通常更低 | 一次 CAS + 一次 volatile 写 |

一句话：**需要中断、超时、公平或多条件队列时才用 `ReentrantLock`；否则 `synchronized` 更不容易写错。** 性能不构成选型理由——无争用时两者都在几十纳秒量级，高争用时谁快取决于临界区和调度，`java-locks` 那篇里 `synchronized` 反而最慢，只是因为 monitor 的竞争列表在 8 线程下退化得厉害。

## 8. 常见坑

- **`unlock()` 不在 `finally` 里**：业务异常会让 `state` 永远停在 1，后续线程全部挂死。正确写法是 `lock(); try { ... } finally { lock.unlock(); }`。
- **`Condition` 绑错锁**：`lockA.newCondition()` 出来的条件，必须用 `lockA` 保护；用 `lockB` 加锁再 `signal` 会抛 `IllegalMonitorStateException`。
- **公平锁不等于绝对公平**：`tryLock()` 仍然会插队，公平性只约束 `lock()` 的排队顺序；而且公平锁只保证「队列里的线程按 FIFO 获得锁」，不保证业务层面的请求顺序。
- **读写锁不能升级**：持有读锁再去拿写锁会死锁；写锁可以降级成读锁，反过来不行。需要原子升级的场景只能重新设计，或者用 `StampedLock` 的转换方法。

## 9. 重点总结

1. **JDK 21 的 AQS 是一次重写，不是小修**：旧的 `addWaiter/acquireQueued/shouldParkAfterFailedAcquire` 已经不存在，统一成一个 `acquire` 循环；状态位只剩 `WAITING/CANCELLED/COND`。
2. **非公平锁的「不公平」只有两次 CAS 的机会**：`initialTryLock` 和 `tryAcquire` 都不看队列；两次失败后照样 FIFO 排队。
3. **公平锁的代价是交接，不是判断**：8 线程短临界区下非公平 160,000,000 ops/s、公平 26,091 ops/s，差 6132 倍；临界区拉长后差距缩到 49.9%。
4. **`tryLock(timeout)` 和 `lockInterruptibly` 是 `Lock` 相对 monitor 的硬能力**：前者准时返回 false，后者在 200ms 内响应中断；`synchronized` 在同样场景下仍等了 1403ms。
5. **`Condition` 的本质是两条队列之间的节点搬运**：`await` 释放全部重入并挂到条件队列，`signal` 搬一个到同步队列，`signalAll` 搬全部；所以它能精确唤醒，而 `notifyAll` 不能。
6. **选型按能力，不按传言**：需要中断/超时/公平/多条件才上 `ReentrantLock`，其余优先 `synchronized`。

## 10. 参考

- OpenJDK 21 源码：`java.base/java/util/concurrent/locks/AbstractQueuedSynchronizer.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/locks/ReentrantLock.java`
- [AbstractQueuedSynchronizer javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/locks/AbstractQueuedSynchronizer.html)
- [ReentrantLock javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/locks/ReentrantLock.html)
- [Condition javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/locks/Condition.html)
- Doug Lea, [The java.util.concurrent Synchronizer Framework](https://gee.cs.oswego.edu/dl/papers/aqs.pdf)
- 本博客：[Java 四种锁跑了一遍](/2026/11/java-locks/)
