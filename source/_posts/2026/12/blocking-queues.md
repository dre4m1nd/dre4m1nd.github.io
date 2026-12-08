---
title: 阻塞队列四兄弟源码解读：LinkedBlockingQueue 的双锁，在 4P4C 下比单锁快 2.9 倍
date: 2026-12-08 16:58:00
description: 拆 JDK 21 的 ArrayBlockingQueue、LinkedBlockingQueue、SynchronousQueue、PriorityBlockingQueue。5,000,000 条实测：1P1C 下 Array 8,503,401 ops/s、Linked 8,169,935；4P4C 下 Array 掉到 4,277,160、Linked 升到 12,195,122（2.9 倍）；公平模式的 ArrayBlockingQueue 只有 12,933 ops/s，差 411 倍；SynchronousQueue 一次往返交接 1,146.8ns。
categories:
  - 技术
tags:
  - 阻塞队列
  - LinkedBlockingQueue
cover: /img/2026/12/blocking-queues.jpg
---

> 上一篇 [ThreadPoolExecutor](/2026/12/threadpool-executor/) 里有一个结论：线程池用什么队列，决定了它的真实形状——无界队列让 `maxPoolSize` 永远用不上，同一份代码从 5435ms 换成有界队列后变成 1091ms。但那篇只把队列当成参数，没拆队列本身。
>
> 这篇拆 JDK 21 的四个实现：ArrayBlockingQueue 为什么只用一把锁，LinkedBlockingQueue 凭什么能用两把，SynchronousQueue 没有容量怎么交接，PriorityBlockingQueue 为什么在 4P4C 下反而最慢。5,000,000 条元素的实测里，Linked 的双锁在 4P4C 下比 Array 的单锁快 2.9 倍；公平模式的 Array 只有 12,933 ops/s，比非公平慢 411 倍。环境 WSL2、16 逻辑核、JDK 21.0.13.1+2（Temurin），不是 JMH，绝对数字只做横向比较。

## 1. 结论先行

| 队列 | 结构 | 锁 | 1P1C ops/s | 4P4C ops/s | 关键结论 |
| --- | --- | --- | --- | --- | --- |
| ArrayBlockingQueue(1024) | 循环数组 | 1 把 + 2 个 Condition | 8,503,401 | 4,277,160 | 单锁在 4P4C 下退化，吞吐接近腰斩 |
| LinkedBlockingQueue(1024) | 链表 + 哨兵 | 2 把（put/take 分离） | 8,169,935 | 12,195,122 | 双锁随并发上升，4P4C 是 Array 的 2.9 倍 |
| SynchronousQueue | 无容量，直接交接 | 无锁（CAS + park） | 3,004,808 | 4,088,307 | 一次往返交接 1,146.8ns，吞吐低于有缓冲队列 |
| PriorityBlockingQueue(1024) | 二叉堆 | 1 把 + notEmpty | 2,858,776 | 904,650 | 堆操作必须串行，4P4C 只剩 1P1C 的 32% |

四句话：

1. **ArrayBlockingQueue 的瓶颈是那把唯一的锁**：`count`、`takeIndex`、`putIndex` 共享，头和尾没法像链表那样拆开；4P4C 比 1P1C 慢 49.7%。
2. **LinkedBlockingQueue 的双锁不是噱头**：`takeLock` 管头、`putLock` 管尾，`count` 用原子变量，4P4C 吞吐反而比 1P1C 高 49.3%。
3. **SynchronousQueue 不存元素**：`put` 必须等到一个 `take` 才算完成，一次往返（两次交接）1,146.8ns；它的价值是「直接扩线程」而不是「缓冲」。
4. **PriorityBlockingQueue 是无界队列**：`put` 永不阻塞，堆的 `siftUp/siftDown` 都在同一把锁里，4P4C 下锁竞争把收益全吃掉了。

## 2. BlockingQueue 的四种语义

`BlockingQueue` 接口把「队列满/空时怎么办」拆成了四组方法，选错方法比选错队列更常见：

| 场景 | 抛异常 | 返回特殊值 | 阻塞 | 带超时 |
| --- | --- | --- | --- | --- |
| 入队 | `add(e)` | `offer(e)` → false | `put(e)` | `offer(e, time, unit)` |
| 出队 | `remove()` | `poll()` → null | `take()` | `poll(time, unit)` |
| 查看队首 | `element()` | `peek()` → null | 无 | 无 |

`put` 和 `take` 在等待时可以被中断，抛 `InterruptedException`；`add` 在满时抛 `IllegalStateException`；`offer` 不等待，满就直接返回 false。线程池内部用的是 `offer`/`poll`（不阻塞工作线程），业务代码做生产者/消费者时才用 `put`/`take`。

这四个实现都支持 `put/take`，但对「满」和「空」的处理完全不同，下面按源码逐个拆。

## 3. ArrayBlockingQueue：一把锁，两个条件

先看字段。队列本体是一个定长数组，加上两个游标和一个计数：

```java
// 存元素的数组，长度在构造时固定，之后不再扩容
final Object[] items;

// 下一个取元素的位置
int takeIndex;

// 下一个放元素的位置
int putIndex;

// 当前元素个数
int count;

// 唯一的一把锁，put 和 take 共用
final ReentrantLock lock;

// 非空条件：消费者在这里等
private final Condition notEmpty;

// 非满条件：生产者在这里等
private final Condition notFull;
```

`put` 和 `take` 的骨架几乎是镜像：

```java
// 入队：先拿锁，满了就在 notFull 上等，放进去后唤醒一个消费者
public void put(E e) throws InterruptedException {
    Objects.requireNonNull(e);
    final ReentrantLock lock = this.lock;
    lock.lockInterruptibly();
    try {
        while (count == items.length)
            notFull.await();
        enqueue(e);
    } finally {
        lock.unlock();
    }
}

// 出队：先拿锁，空了就在 notEmpty 上等，取走后唤醒一个生产者
public E take() throws InterruptedException {
    final ReentrantLock lock = this.lock;
    lock.lockInterruptibly();
    try {
        while (count == 0)
            notEmpty.await();
        return dequeue();
    } finally {
        lock.unlock();
    }
}
```

真正的入队/出队只是挪游标和改计数，信号在 `enqueue/dequeue` 里发：

```java
// 写数组、推进 putIndex、计数加一，然后唤醒一个等待的消费者
private void enqueue(E e) {
    final Object[] items = this.items;
    items[putIndex] = e;
    if (++putIndex == items.length) putIndex = 0;
    count++;
    notEmpty.signal();
}

// 读数组、推进 takeIndex、计数减一，然后唤醒一个等待的生产者
private E dequeue() {
    final Object[] items = this.items;
    E e = (E) items[takeIndex];
    items[takeIndex] = null;
    if (++takeIndex == items.length) takeIndex = 0;
    count--;
    if (itrs != null)
        itrs.elementDequeued();
    notFull.signal();
    return e;
}
```

为什么不能像链表那样拆成两把锁？因为 `count` 同时被生产者和消费者修改，`putIndex` 和 `takeIndex` 又都围着同一个数组转。拆锁就得把 `count` 变成原子变量，还要处理「生产者看到 count 快满、消费者同时看到 count 快空」的窗口，以及迭代器的弱一致性。ArrayBlockingQueue 的选择是**用一把锁换简单和可预测**，代价就是 4P4C 下的锁竞争。

实测 1P1C 时它能跑到 8,503,401 ops/s，4P4C 掉到 4,277,160 ops/s，少了 49.7%：

```text
ArrayBlockingQueue(1024)  P=1 C=1 items=5,000,000 time= 588ms ops/s=8,503,401
ArrayBlockingQueue(1024)  P=4 C=4 items=5,000,000 time=1169ms ops/s=4,277,160
```

构造函数还支持公平模式：`new ArrayBlockingQueue<>(1024, true)` 会把内部 `ReentrantLock` 设成公平锁。代价和上一篇 AQS 里测到的一模一样——每次交接都要真实唤醒线程：

```text
fair=false  P=4 C=4 items=2,000,000 time= 376ms ops/s=5,319,149
fair=true   P=4 C=4 items= 100,000 time=7732ms ops/s=   12,933
```

公平模式只有 12,933 ops/s，比非公平慢 411 倍；100,000 条要跑 7.7 秒，和 AQS 那篇里公平锁 26,091 ops/s 是同一个量级（这里一次元素传递要经过 put 和 take 两次加锁，所以单次交接的成本还要乘二）。**除非业务明确要求 FIFO 的等待顺序，否则不要开公平模式。**

## 4. LinkedBlockingQueue：两把锁，一个原子计数

链表实现把队头和队尾拆成了两个互不相交的区域，于是可以把锁也拆开：

```java
// 容量；不传就是 Integer.MAX_VALUE，也就是「无界」
private final int capacity;

// 元素个数用原子变量维护，不归任何一把锁独占
private final AtomicInteger count = new AtomicInteger();

// 哨兵头节点，head.item 永远为 null
private transient Node<E> head;

// 尾节点，新元素挂在它后面
private transient Node<E> last;

// 取元素专用锁；notEmpty 挂在它下面
private final ReentrantLock takeLock = new ReentrantLock();
private final Condition notEmpty = takeLock.newCondition();

// 放元素专用锁；notFull 挂在它下面
private final ReentrantLock putLock = new ReentrantLock();
private final Condition notFull = putLock.newCondition();
```

`put` 只拿 `putLock`，`take` 只拿 `takeLock`，两者可以真正并行：

```java
// 入队：满了在 notFull 上等；入队后只在「还没满」时继续唤醒其他生产者
public void put(E e) throws InterruptedException {
    if (e == null) throw new NullPointerException();
    final int c;
    final Node<E> node = new Node<E>(e);
    final ReentrantLock putLock = this.putLock;
    final AtomicInteger count = this.count;
    putLock.lockInterruptibly();
    try {
        while (count.get() == capacity) {
            notFull.await();
        }
        enqueue(node);
        c = count.getAndIncrement();
        if (c + 1 < capacity)
            notFull.signal();
    } finally {
        putLock.unlock();
    }
    if (c == 0)
        signalNotEmpty();
}
```

`take` 是镜像，但它要在**释放 takeLock 之后**才去拿 `putLock` 发信号，避免两把锁嵌套：

```java
// 出队：空了在 notEmpty 上等；取走后只在「还有元素」时继续唤醒消费者
public E take() throws InterruptedException {
    final E x;
    final int c;
    final AtomicInteger count = this.count;
    final ReentrantLock takeLock = this.takeLock;
    takeLock.lockInterruptibly();
    try {
        while (count.get() == 0) {
            notEmpty.await();
        }
        x = dequeue();
        c = count.getAndDecrement();
        if (c > 1)
            notEmpty.signal();
    } finally {
        takeLock.unlock();
    }
    if (c == capacity)
        signalNotFull();
    return x;
}
```

两个 `signal` 辅助方法各自去拿对方的锁，而且只发一个信号：

```java
// 从 put 路径唤醒消费者：需要拿 takeLock 才能 signal notEmpty
private void signalNotEmpty() {
    final ReentrantLock takeLock = this.takeLock;
    takeLock.lock();
    try {
        notEmpty.signal();
    } finally {
        takeLock.unlock();
    }
}
```

这段代码里有三个容易看漏的设计：

1. **`count` 不归任何一把锁独占**：`put` 在持有 `putLock` 时只可能增加 `count`，`take` 在持有 `takeLock` 时只可能减少；原子变量保证两边看到的数字一致。
2. **信号是「级联」的**：`put` 只在 `c + 1 < capacity` 时唤醒另一个生产者，`take` 只在 `c > 1` 时唤醒另一个消费者；最后一个空位/元素由**对方**的路径负责唤醒，避免每次操作都 `signalAll`。
3. **跨锁信号放在锁外**：`signalNotEmpty()` 在 `putLock` 释放之后才调用，避免 `putLock → takeLock` 的嵌套；`take` 里的 `signalNotFull()` 同理。两个方向都只在锁外拿对方的锁，不会形成环。

双锁的收益在 4P4C 下非常直接：

```text
LinkedBlockingQueue(1024) P=1 C=1 items=5,000,000 time= 612ms ops/s=8,169,935
LinkedBlockingQueue(1024) P=4 C=4 items=5,000,000 time= 410ms ops/s=12,195,122
```

1P1C 时两把锁没有并发的机会，性能和 Array 差不多（8.17M vs 8.50M）；4P4C 时生产者和消费者真正并行，吞吐反而涨了 49.3%，变成 Array 单锁的 2.9 倍。

代价是**弱一致性**：`size()` 是 `count.get()`，`contains()`/`remove()` 需要同时拿两把锁（`fullyLock`），迭代器只能保证「创建时的元素快照，之后可能看到新元素，但不会看到同一个元素两次」。需要强一致遍历时，这不是合适的容器。

## 5. SynchronousQueue：没有容量，只有交接

`SynchronousQueue` 不存元素。`put` 把元素交给一个正在等待的 `take`，或者自己挂起等 `take` 来取；`take` 同理。它的 `size()` 永远是 0，`isEmpty()` 永远是 true。

JDK 21 的实现比名字看起来复杂：内部 `Transferer` 继承了 `LinkedTransferQueue`，非公平模式走 LIFO 栈，公平模式走 FIFO 队列：

```java
// 非公平模式用 xferLifo：把 head 当栈顶，后到的线程先匹配
// 公平模式用父类的 xfer：FIFO 队列
private Object xfer(Object e, long nanos) {
    Transferer<E> x = transferer;
    return (fair) ? x.xfer(e, nanos) : x.xferLifo(e, nanos);
}

// put：e 非空，一直等到有人取走；返回 null 表示交接成功
public void put(E e) throws InterruptedException {
    Objects.requireNonNull(e);
    if (!Thread.interrupted()) {
        if (xfer(e, Long.MAX_VALUE) == null)
            return;
        Thread.interrupted();
    }
    throw new InterruptedException();
}
```

它和另外三个队列最大的区别是「完成的定义」：`put` 返回时，元素已经被某个消费者拿走了，而不是「放进了缓冲区」。所以它天然适合「生产者必须确认消费者接手」的握手场景，也是 `Executors.newCachedThreadPool()` 的默认队列——没有空闲线程时，`offer` 直接失败，线程池就新建线程；有线程在等，就完成交接，不占内存。

实测一次往返（主线程 `put`+`take`，对端 `take`+`put`，共两次交接）1,146.8ns，折合单次交接约 573ns；吞吐 3.0M～4.1M ops/s：

```text
SynchronousQueue  P=1 C=1 items=5,000,000 time=1664ms ops/s=3,004,808
SynchronousQueue  P=4 C=4 items=5,000,000 time=1223ms ops/s=4,088,307
SynchronousQueue  round-trips=200,000 total=229ms per-rt=1,146.8ns
```

这比 Array/Linked 的 8M+ 低，但它的延迟语义不同：有缓冲队列的 `put` 返回只代表「进队」，不代表「被消费」；SynchronousQueue 的 `put` 返回就是一次真实的线程间交接。源码注释里也写了这个取舍：LIFO 在低争用下通常更快、在高争用下更慢，但更适合线程池这类资源管理场景（时间局部性好），不适合消息传递。

## 6. PriorityBlockingQueue：堆 + 单锁 + 无界

优先队列的底层是一个二叉堆数组，`queue[0]` 永远是最小元素：

```java
// 平衡二叉堆：queue[n] 的子节点是 queue[2n+1] 和 queue[2n+2]
private transient Object[] queue;

// 当前元素个数
private transient int size;

// 所有操作共用一把锁
private final ReentrantLock lock = new ReentrantLock();

// 只在队列空时等待
private final Condition notEmpty = lock.newCondition();

// 扩容用的自旋锁，避免分配数组时长时间持锁
private transient volatile int allocationSpinLock;
```

入队先 `siftUp`，出队先 `siftDown`，两者都在同一把锁里：

```java
// 入队：无界，所以永远不阻塞；堆满就扩容，再上浮
public boolean offer(E e) {
    if (e == null)
        throw new NullPointerException();
    final ReentrantLock lock = this.lock;
    lock.lock();
    int n, cap;
    Object[] es;
    while ((n = size) >= (cap = (es = queue).length))
        tryGrow(es, cap);
    try {
        final Comparator<? super E> cmp;
        if ((cmp = comparator) == null)
            siftUpComparable(n, e, es);
        else
            siftUpUsingComparator(n, e, es, cmp);
        size = n + 1;
        notEmpty.signal();
    } finally {
        lock.unlock();
    }
    return true;
}

// put 就是 offer：无界队列永远不会满，所以 put 不会阻塞
public void put(E e) {
    offer(e);
}
```

`take` 要先 `dequeue`，为空时在 `notEmpty` 上等：

```java
// 出队：堆顶为空就等；siftDown 把最后一个元素下沉到正确位置
public E take() throws InterruptedException {
    final ReentrantLock lock = this.lock;
    lock.lockInterruptibly();
    E result;
    try {
        while ((result = dequeue()) == null)
            notEmpty.await();
    } finally {
        lock.unlock();
    }
    return result;
}
```

两个语义要点：

- **无界**：`put` 永远不阻塞；容量参数只是初始数组大小，满了会扩容。实测构造 `capacity=1` 的队列连续 `put` 100,000 次，全部成功，`size()` 最终是 100,000。
- **不保证同优先级 FIFO**：堆只保证「最小元素在堆顶」，两个相等的元素谁先出队取决于 `siftUp/siftDown` 的路径，不是插入顺序。需要稳定顺序时，要在元素里加一个自增序号做次级比较。

200,000 个随机整数进出，顺序全对：

```text
put 200,000 random ints, take sorted=true, remaining=0
capacity=1 queue accepted 100,000 puts without blocking: size=100000
```

但它的并发扩展性最差：1P1C 2,858,776 ops/s，4P4C 只剩 904,650 ops/s，是 1P1C 的 32%。原因不是锁的实现，而是**堆操作天然串行**：每次 `put` 都要从叶子上浮，每次 `take` 都要从根下沉，任何时刻只有一个线程能改堆；4 个生产者/消费者只是在抢同一把锁，排队时间比干活时间还长。

## 7. 实测方法与完整数据

所有数字来自同一台机器、同一个 JVM、同一份代码：

- WSL2 Ubuntu，16 逻辑核，JDK 21.0.13.1+2（Temurin）；
- 每轮 5,000,000 条元素，先用 500,000 条预热；
- 生产者和消费者用 `CountDownLatch` 同时起跑，墙钟计时，等所有线程 `join` 完停表；
- 线程启动顺序用固定种子打乱，避免「消费者总是先起跑」这种偏差；
- 不是 JMH，没有做死代码消除和 GC 控制，绝对数字只做横向比较。

完整输出：

```text
-- P=1 C=1 --
ArrayBlockingQueue(1024)         items=5,000,000 time= 588ms ops/s=8,503,401
LinkedBlockingQueue(1024)        items=5,000,000 time= 612ms ops/s=8,169,935
SynchronousQueue                 items=5,000,000 time=1664ms ops/s=3,004,808
PriorityBlockingQueue(1024)      items=5,000,000 time=1749ms ops/s=2,858,776

-- P=4 C=4 --
ArrayBlockingQueue(1024)         items=5,000,000 time=1169ms ops/s=4,277,160
LinkedBlockingQueue(1024)        items=5,000,000 time= 410ms ops/s=12,195,122
SynchronousQueue                 items=5,000,000 time=1223ms ops/s=4,088,307
PriorityBlockingQueue(1024)      items=5,000,000 time=5527ms ops/s=  904,650
```

从这张表能读出三件事：

- **单锁队列在并发上升时退化**：Array 从 8.50M 掉到 4.28M；Priority 从 2.86M 掉到 0.90M，后者还叠加了堆操作的串行性。
- **双锁队列在并发上升时扩展**：Linked 从 8.17M 涨到 12.20M，因为 `put` 和 `take` 真正并行。
- **无缓冲队列的吞吐不是强项**：SynchronousQueue 在 3M～4M，但它换来的是「返回即交接」的语义和零容量。

## 8. 和线程池的联动：队列选择决定形状

把上一篇的线程池结论和这篇的队列实现放在一起，选型就清楚了：

| 队列 | 线程池行为 | 适用场景 | 风险 |
| --- | --- | --- | --- |
| `LinkedBlockingQueue`（无界） | 线程数停在 core，`maxPoolSize` 永远用不上 | 任务量可控、想限制并发数 | 任务堆积导致 OOM；上一篇 5435ms 的排队尾巴 |
| `ArrayBlockingQueue(n)` | core 满 → 进队列 → 队列满才扩到 max → 拒绝 | 需要背压、内存可控 | 队列大小和 max 要一起调 |
| `SynchronousQueue` | 没有空闲线程就直接扩到 max 或拒绝 | `cachedThreadPool`、短任务 | 任务一多就疯狂建线程 |
| `PriorityBlockingQueue` | 无界，永远不触发扩容线程；按优先级出队 | 优先级调度 | 低优先级任务可能饿死；堆锁竞争 |

`Executors.newFixedThreadPool(n)` 内部就是无界 `LinkedBlockingQueue`，所以它永远是 n 个线程；`newCachedThreadPool()` 用 `SynchronousQueue`，所以线程数可以无限涨。**不要只看线程池名字，要看它塞了什么队列。**

队列选完再配拒绝策略：有界队列满时，默认的 `AbortPolicy` 抛 `RejectedExecutionException`；`CallerRunsPolicy` 让提交线程自己跑，天然形成背压；`DiscardPolicy`/`DiscardOldestPolicy` 静默丢任务，除非业务能接受丢，否则不要用。

## 9. 常见坑

- **`put` 和 `offer` 的语义别混**：无界队列上 `put` 永不阻塞；有界队列满时 `offer(e)` 立刻返回 false，`put(e)` 会一直等；`add(e)` 满时直接抛异常。
- **`SynchronousQueue` 没有消费者就永远等**：`put` 会挂起，`offer(e)` 才会立刻返回 false。线程池里用它，必须接受「没有空闲线程就新建线程」的行为。
- **`PriorityBlockingQueue` 不是稳定排序**：相同优先级的元素出队顺序不确定；元素可变时不要在入队后修改参与比较的字段，堆不会自动重排。
- **公平模式很贵**：ArrayBlockingQueue 的 `fair=true` 实测只有 12,933 ops/s，是非公平的 1/411；只有明确需要 FIFO 等待顺序时才开。
- **`LinkedBlockingQueue` 的无界是默认值**：不传容量就是 `Integer.MAX_VALUE`，等于把 OOM 风险留给运行时；线程池里尤其要显式给容量。

## 10. 重点总结

1. **ArrayBlockingQueue 用一把锁换简单**：数组的头尾和 `count` 共享，拆锁的成本高于收益；4P4C 下吞吐从 8.50M 掉到 4.28M。
2. **LinkedBlockingQueue 的双锁建立在「头尾不相交 + 原子 count」上**：`putLock`/`takeLock` 各自独立，跨锁信号放在锁外；4P4C 下 12.20M，是 Array 的 2.9 倍。
3. **SynchronousQueue 的语义是交接，不是缓冲**：`put` 返回时元素已经被取走；一次往返 1,146.8ns（单次交接约 573ns），适合线程池的直接扩容，不适合削峰。
4. **PriorityBlockingQueue 是无界堆**：`put` 永不阻塞，堆操作必须串行；4P4C 只剩 1P1C 的 32%，适合优先级调度而不是高吞吐。
5. **公平模式统一很贵**：ArrayBlockingQueue 的公平锁 12,933 ops/s，比非公平慢 411 倍，和 AQS 那篇的公平锁代价一致。
6. **线程池选型先看队列**：无界队列让 `maxPoolSize` 失效，有界队列才能形成背压，`SynchronousQueue` 用线程数换缓冲。

## 11. 参考

- OpenJDK 21 源码：`java.base/java/util/concurrent/ArrayBlockingQueue.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/LinkedBlockingQueue.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/SynchronousQueue.java`
- OpenJDK 21 源码：`java.base/java/util/concurrent/PriorityBlockingQueue.java`
- [BlockingQueue javadoc（Java 21）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/BlockingQueue.html)
- 本博客：[ThreadPoolExecutor 源码解读](/2026/12/threadpool-executor/)
- 本博客：[AQS 源码解读](/2026/12/aqs-reentrantlock/)
