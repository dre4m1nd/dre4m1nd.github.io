---
title: JUC 四件套实测：CountDownLatch、CyclicBarrier、Semaphore、Phaser 怎么选
date: 2026-12-10 15:45:00
description: 四种同步工具都叫“等”，语义却完全不同：CountDownLatch 一次性、CyclicBarrier 可重用但会 broken、Semaphore 不检查 owner、Phaser 能动态注册。用 JDK 21 跑 8 线程门闩、3 轮屏障、2 许可限流和 3 阶段 Phaser，把返回值和坑都量出来。
categories:
  - 技术
tags:
  - CountDownLatch
  - Phaser
cover: /img/2026/12/juc-tools.jpg
---

> `CountDownLatch`、`CyclicBarrier`、`Semaphore`、`Phaser` 经常被一起归成“JUC 同步工具”，但它们解决的是四种不同的问题：一次性等待、固定参与方的多轮碰头、按许可限流、可动态增删参与方的分阶段同步。用错不会报错，只会死锁或者永远等不到。
>
> 这篇按 JDK 21.0.13.1 的源码拆开讲，并附本机实测：8 线程门闩从释放到全部完成 103ms（启动偏移 219–455µs）；3 线程 3 轮屏障，屏障动作执行 3 次；2 个许可跑 8 个 200ms 任务共 810ms，最大并发 2；Phaser 3 个阶段正常推进，终止时返回负值。环境 WSL2、16 逻辑核、JDK 21。

## 1. 结论先行

| 工具 | 状态模型 | 能否重用 | 参与方 | 阻塞语义 | 典型场景 |
| --- | --- | --- | --- | --- | --- |
| `CountDownLatch` | AQS `state` = 计数 | **不能** | 固定 | `await` 等到计数为 0 | 启动门闩、等 N 个任务结束 |
| `CyclicBarrier` | `count` + `generation` | **能** | 固定 | 所有参与方到齐才一起放行 | 多轮并行计算、分片汇合 |
| `Semaphore` | AQS `state` = 许可数 | 能 | 动态 | `acquire` 拿不到许可就等 | 限流、连接池、并发上限 |
| `Phaser` | `phase + parties + unarrived` | **能** | **动态** | `arrive` 登记到达，`awaitAdvance` 等阶段 | 多阶段流水线、动态增减参与者 |

四句话：

1. **`CountDownLatch` 是一次性的**：计数到 0 就永远停在 0，不能 reset；需要重复使用就换 `CyclicBarrier` 或 `Phaser`。
2. **`CyclicBarrier` 的“循环”靠换 `generation`**：一轮结束后 `signalAll` 并新建 generation；超时、中断或屏障动作抛异常会把当前 generation 标记为 broken，所有等待者收到 `BrokenBarrierException`。
3. **`Semaphore` 只管许可数量，不管谁持有**：`release()` 不检查 owner，放多了许可就真的变多；`tryAcquire()` 在公平模式下也允许插队。
4. **`Phaser` 是这四个里唯一支持动态注册的**：`register`/`arriveAndDeregister` 可以中途改变参与方；终止时返回值可能是负数，判断终止要用 `isTerminated()`。

## 2. CountDownLatch：一次性门闩

`CountDownLatch` 的内部只有一个 AQS 子类，`state` 就是剩余计数：

```java
// 计数就是 AQS 的 state；构造时写入，之后只减不增
private static final class Sync extends AbstractQueuedSynchronizer {
    Sync(int count) {
        setState(count);
    }

    // await 走共享获取：state 为 0 才成功，否则排队
    protected int tryAcquireShared(int acquires) {
        return (getState() == 0) ? 1 : -1;
    }

    // countDown：CAS 把 state 减一，减到 0 时唤醒所有等待者
    protected boolean tryReleaseShared(int releases) {
        for (;;) {
            int c = getState();
            if (c == 0)
                return false;
            int nextc = c - 1;
            if (compareAndSetState(c, nextc))
                return nextc == 0;
        }
    }
}
```

`await()` 最终调用 `sync.acquireSharedInterruptibly(1)`：只要 `state != 0` 就进 AQS 队列，`countDown()` 把 `state` 减到 0 时通过 `tryReleaseShared` 返回 true，AQS 唤醒所有共享等待者。

实测用两个门闩做“起跑线”：8 个线程先 `ready.countDown()`，再 `start.await()`；主线程等 `ready` 归零后一次性 `start.countDown()`。

```text
release -> all done: 103ms
thread start offset: min=219us max=455us spread=236us
start count after release=0
```

8 个线程从释放到全部完成 103ms（每个线程睡 100ms），启动偏移最大 455µs，说明 `countDown()` 的唤醒是接近同时的。`start` 的计数在释放后是 0，不会变成负数。

超时行为也很直接：

```text
await(100ms) with count=1: ok=false elapsed=102ms
after countDown: await(1s)=true count=0
countDown at zero: count=0
```

`await(100ms)` 在计数没归零时准时返回 false；归零后 `await` 返回 true；已经是 0 时再 `countDown()`，`tryReleaseShared` 里的 `c == 0` 分支直接返回 false，计数保持 0。

**关键限制**：没有 `reset()`。想复用只能新建一个 latch，或者换 `CyclicBarrier`/`Phaser`。另外 `countDown()` 通常要放在 `finally` 里，否则任务异常会让主线程永远等下去。

## 3. CyclicBarrier：可重用，但会 broken

`CyclicBarrier` 没有直接复用 AQS，而是用 `ReentrantLock + Condition` 自己维护计数和代数：

```java
// 所有等待者共用的锁和条件
private final ReentrantLock lock = new ReentrantLock();
private final Condition trip = lock.newCondition();

// 固定参与方数量，以及到齐后执行的动作
private final int parties;
private final Runnable barrierCommand;

// 当前代数；每次放行后换一个新的 Generation
private Generation generation = new Generation();

// 当前这一代还有多少个没到
private int count;
```

核心在 `dowait`：

```java
// 到达后先把 count 减一；减到 0 的线程负责执行屏障动作并放行
int index = --count;
if (index == 0) {
    Runnable command = barrierCommand;
    if (command != null) {
        try {
            command.run();
        } catch (Throwable ex) {
            breakBarrier();
            throw ex;
        }
    }
    nextGeneration();
    return 0;
}
```

`nextGeneration()` 做两件事：`trip.signalAll()` 唤醒这一代所有等待者，然后把 `count` 重置为 `parties`，并新建一个 `Generation`。所以下一轮 `await()` 会自动进入新一代，不需要手动 reset。

`await()` 返回的是**到达序号**，不是“第几个通过”。最后到达、把 `count` 减到 0 的线程拿到 0；其余线程拿到 1..parties-1。实测 3 个线程跑 3 轮：

```text
barrier action run=1 thread=worker-2
worker-2 passed round 1 index=0
worker-0 passed round 1 index=2
worker-1 passed round 1 index=1
...
barrier runs=3 parties=3 broken=false
```

屏障动作执行了 3 次，每次都在最后到达的线程里跑；3 轮结束后 `parties` 仍是 3，`broken=false`。

超时会把当前这一代直接打破：

```text
first await timed out, barrier is now broken
second await threw BrokenBarrierException, broken=true
```

`dowait` 在 `nanos <= 0` 时调用 `breakBarrier()`：把 `generation.broken` 置 true、`count` 重置、`signalAll`。所有等待者醒来后检查 `g.broken`，抛 `BrokenBarrierException`。中断和屏障动作抛异常也会走同样的路径。

**两个容易踩的点**：

- 线程池里如果线程数少于 `parties`，`await()` 会永远等不齐；`CyclicBarrier` 不会帮你扩容。
- 一旦 broken，这一代就废了；可以调用 `reset()` 重新开始，但 reset 会让正在等待的线程收到 `BrokenBarrierException`，不适合当常规恢复手段。

## 4. Semaphore：许可数量，不检查 owner

`Semaphore` 也基于 AQS，`state` 表示当前可用许可数：

```java
// 非公平获取：CAS 把 state 减去 acquires；不够就返回负数去排队
final int nonfairTryAcquireShared(int acquires) {
    for (;;) {
        int available = getState();
        int remaining = available - acquires;
        if (remaining < 0 ||
            compareAndSetState(available, remaining))
            return remaining;
    }
}

// 释放：CAS 把许可加回去；没有 owner 校验，谁都能 release
protected final boolean tryReleaseShared(int releases) {
    for (;;) {
        int current = getState();
        int next = current + releases;
        if (next < current)
            throw new Error("Maximum permit count exceeded");
        if (compareAndSetState(current, next))
            return true;
    }
}
```

`acquire()` 拿不到许可就进 AQS 队列；`release()` 把许可加回去并唤醒等待者。实测 2 个许可、8 个任务、每个任务睡 200ms：

```text
task-1 acquired
task-0 acquired
...
8 tasks finished in 810ms, maxActive=2, permits=2
```

8 个任务分 4 批执行，理论时间 4×200ms=800ms，实测 810ms；过程中最大并发是 2，结束后许可回到 2。

`tryAcquire(timeout)` 的行为：

```text
tryAcquire(100ms) with 0 permits: ok=false elapsed=103ms
after release: tryAcquire=true
```

没有许可时准时等 100ms 返回 false；别人 `release()` 后立刻能拿到。

**最反直觉的一点**：`release()` 不检查当前线程是否真的持有许可。多放几个许可，池子就真的变大：

```text
new Semaphore(2); release(5) -> permits=7
```

这不是 bug，是 `Semaphore` 的设计：它只维护一个计数器，不记录 owner。所以 `release()` 必须和 `acquire()` 成对放在 `finally` 里；异常路径漏掉 release 会泄漏许可，重复 release 会把并发上限抬高。

公平模式也有个细节：`new Semaphore(1, true)` 只保证 `acquire()` 按 FIFO 排队；`tryAcquire()` 仍然使用 `nonfairTryAcquireShared`，允许插队。要严格遵守公平性，就用带超时的 `tryAcquire(timeout)` 或只用 `acquire()`。

## 5. Phaser：分阶段，还能动态加减人

`Phaser` 把这四个工具里最复杂的状态压进一个 `long`：

```java
// 高 32 位是 phase，低 32 位里高 16 位是 parties、低 16 位是 unarrived
private volatile long state;

private static final int  PARTIES_SHIFT   = 16;
private static final int  PHASE_SHIFT     = 32;
private static final int  UNARRIVED_MASK  = 0xffff;
private static final long PARTIES_MASK    = 0xffff0000L;
private static final long TERMINATION_BIT = 1L << 63;
```

到达逻辑在 `doArrive`：把 `unarrived` 减一，减到 0 时调用 `onAdvance(phase, registeredParties)`；返回 true 就置终止位，否则 phase 加一、唤醒这一阶段的等待者。

```java
// 最后一个到达的线程负责推进阶段
if (unarrived == 1) {
    long n = s & PARTIES_MASK;
    int nextUnarrived = (int) n >>> PARTIES_SHIFT;
    if (root == this) {
        if (onAdvance(phase, nextUnarrived))
            n |= TERMINATION_BIT;
        else if (nextUnarrived == 0)
            n |= EMPTY;
        else
            n |= nextUnarrived;
        int nextPhase = (phase + 1) & MAX_PHASE;
        n |= (long) nextPhase << PHASE_SHIFT;
        STATE.compareAndSet(this, s, n);
        releaseWaiters(phase);
    }
    // ...
}
```

默认的 `onAdvance` 是“注册方为 0 就终止”：

```java
// 默认行为：没有注册方时终止；想继续复用就重写返回 false
protected boolean onAdvance(int phase, int registeredParties) {
    return registeredParties == 0;
}
```

实测 3 个线程、3 个阶段，重写 `onAdvance` 在第 3 个阶段结束后终止：

```text
onAdvance phase=0 registered=3
worker-0 returned phase=1
...
onAdvance phase=1 registered=3
...
onAdvance phase=2 registered=3
worker-0 returned phase=-2147483645
worker-1 returned phase=3
worker-2 returned phase=-2147483645
terminated=true registered=3
```

这里有两个细节：

- **终止时返回值不统一**：触发终止的那个线程可能拿到下一 phase（3），其他等待者拿到负数（`Integer.MIN_VALUE + n`）。不要用返回值判断是否终止，用 `isTerminated()`。
- **`registered` 不会因为终止变成 0**：终止只置位，不清零参与方；`getRegisteredParties()` 仍是 3。

`arriveAndDeregister()` 可以中途减人：

```text
deregister returned phase=0 registered=1
main advanced to phase=1 registered=1
```

一个参与方到达后注销，注册数从 2 变 1；另一个参与方继续推进到下一阶段。`register()` 则可以在运行中加人，但要注意：如果当前阶段已经全部到达（`unarrived == 0`），`register()` 会先等这一阶段推进，再把新参与方算进下一阶段。

**Phaser 的坑**：

- `arrive()` 只是登记到达，不等阶段推进；要等就用 `arriveAndAwaitAdvance()` 或 `awaitAdvance(phase)`。
- `awaitAdvance()` 不响应中断；需要可中断版本用 `awaitAdvanceInterruptibly()`。
- `onAdvance` 在最后一个到达的线程里执行，必须短小；在里面阻塞会拖住整个阶段。
- 参与方上限是 65535（16 位），超过会抛 `IllegalStateException`。

## 6. 怎么选

| 需求 | 选 | 原因 |
| --- | --- | --- |
| 等 N 个任务全部完成，只等一次 | `CountDownLatch` | 计数到 0 就结束，语义最简单 |
| N 个线程多轮碰头，每轮一起开始 | `CyclicBarrier` | 自动换 generation，可重复 await |
| 限制同时执行的任务数 | `Semaphore` | 许可模型就是并发上限 |
| 多阶段流水线，参与方会增减 | `Phaser` | 唯一支持 `register`/`arriveAndDeregister` |
| 只需要“等一个条件成立” | `Condition` / `CountDownLatch(1)` | 不必上更重的工具 |

再补三条经验：

1. **线程池里用 `CyclicBarrier` 前先算线程数**：池子小于 `parties` 会永久等待；用 `Phaser` 动态注册也不能解决“池子不够”的问题。
2. **`Semaphore` 的 release 一定放 finally**：它不是锁，没有 owner 校验，漏 release 不会报错，只会慢慢把并发上限抬高。
3. **`Phaser` 的返回值只用来判断“是否被中断/终止”**，不要拿它当业务阶段号；阶段号用 `getPhase()` 或自己维护。

## 7. 实测环境与原始输出

- WSL2 Ubuntu，16 逻辑核，JDK 21.0.13.1+2（Temurin）
- 实验目录：`labs/juc-tools/`
- 运行：`java -cp . JucToolsLab all`
- 原始输出：`labs/juc-tools/logs/run.txt`

四个实验都不是 JMH 基准，数字只用来说明行为和量级：门闩的启动偏移、屏障的重用次数、信号量的分批时间、Phaser 的阶段推进。

## 8. 重点总结

1. **`CountDownLatch` 是一次性的**：`state` 只减不增，到 0 后不能 reset；`countDown` 在 0 时是空操作。
2. **`CyclicBarrier` 的可重用靠 generation**：每轮 `signalAll` 后新建 generation；超时/中断/动作异常会 broken，所有等待者抛 `BrokenBarrierException`。
3. **`Semaphore` 是许可计数器，不是锁**：没有 owner，`release` 多了许可就真的变多；公平模式只约束 `acquire`，`tryAcquire` 仍可插队。
4. **`Phaser` 是唯一支持动态参与方的**：`state` 一个 long 装 phase/parties/unarrived；终止返回负值，用 `isTerminated()` 判断。
5. **选型看“等的语义”**：一次性等待用 latch，多轮碰头用 barrier，限流用 semaphore，分阶段/动态参与方用 phaser。

## 9. 参考

- OpenJDK 21 源码：`java.base/java/util/concurrent/CountDownLatch.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/CyclicBarrier.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/Semaphore.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/Phaser.java`
- [CountDownLatch javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CountDownLatch.html)
- [CyclicBarrier javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/CyclicBarrier.html)
- [Semaphore javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/Semaphore.html)
- [Phaser javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/Phaser.html)
