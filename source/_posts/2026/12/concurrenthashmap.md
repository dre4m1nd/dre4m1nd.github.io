---
title: ConcurrentHashMap 源码解读：一个 int 字段装下了三种状态
date: 2026-12-05 23:26:09
description: 读 JDK 21 的 ConcurrentHashMap 源码，把三件事讲透：sizeCtl 这一个 int 怎么同时编码「未初始化 / 扩容中 / 扩容阈值」三种状态（实测抓到扩容中的负值 -2146369531，低 16 位解出 4 个线程正在参与扩容）；putVal 的三条路径为什么是「空桶 CAS、非空桶 synchronized、迁移中帮忙搬迁」的混合锁；computeIfAbsent 靠 ReservationNode 占位保证映射函数只执行一次（16 线程并发实测三次都是 1 次）。最后查清一个反直觉现象的真因：并发写入时 99.8% 的 put 的 binCount<=1，addCount 直接跳过扩容检查，于是 1M 的表装下 200 万条，装载因子 1.91。
categories:
  - 技术
tags:
  - ConcurrentHashMap
  - Java
  - 源码解读
cover: /img/2026/12/concurrenthashmap.jpg
---

> 并发容器的源码里，最值得读的不是算法，是**状态怎么塞进一个字段**。`ConcurrentHashMap` 用一个 `volatile int sizeCtl` 同时表达三件事：还没初始化时它存初始容量、初始化时它是 `-1`、扩容时它是一个负数（低 16 位是参与搬迁的线程数）、平时它是扩容阈值。
>
> 这篇用 JDK 21 的真实源码 + 反射实测，把三个机制讲清楚：**`sizeCtl` 的状态机、`putVal` 的混合锁、`computeIfAbsent` 的占位防重**。最后查清一个源码注释里没写的现象——并发写入时 99.8% 的 `put` 不触发扩容检查，200 万条只扩到 1M（装载因子 1.91），`get` 慢一成左右。

## 1. 结论先行

| 机制 | 源码里的做法 | 实测 |
| --- | --- | --- |
| 初始化控制 | `sizeCtl` 一个字段编码三种状态 | 未初始化 0 / 首次 put 后 12（阈值）/ 扩容中负值 |
| 写路径 | 空桶 CAS、非空桶 `synchronized` 锁桶头、迁移中帮忙 | 三条路径都能触发 |
| 并发计数 | `baseCount` + `CounterCell[]` 分散热点 | 无竞争 `counterCells=null`，8 线程后长度 8 |
| 防重复计算 | `ReservationNode` 占位 | 16 线程并发，映射函数执行 1 次 |
| 扩容 | 多线程按 `stride` 分片搬迁；`binCount <= 1` 的写入跳过扩容检查 | 8 线程 200 万条只扩到 1M，装载因子 1.91 |

三句话：

1. **`sizeCtl` 是状态机不是阈值**。负数表示「正在初始化或扩容」，负数的低 16 位是参与扩容的线程数。
2. **写操作不加全局锁**。空桶用 CAS，非空桶只锁那一个桶的头节点，扩容时其他线程不阻塞而是去帮忙。
3. **`computeIfAbsent` 保证映射函数只执行一次**，靠的是一个临时占位节点，不是靠锁整个表。

## 2. `sizeCtl`：一个 int 装三种状态

源码里的注释（第 790 行附近）写得很清楚：

```java
/**
 * Table initialization and resizing control.  When negative, the
 * table is being initialized or resized: -1 for initialization,
 * else -(1 + the number of active resizing threads).  Otherwise,
 * when table is null, holds the initial table size to use upon
 * creation, or 0 for default. After initialization, holds the
 * next element count value upon which to resize the table.
 */
private transient volatile int sizeCtl;
```

翻译一下，四种取值：

| 值 | 含义 |
| --- | --- |
| `0` | 默认，还没初始化 |
| `> 0` 且 `table == null` | 初始化时用的容量 |
| `-1` | 正在初始化（某个线程拿到了初始化权） |
| `< 0` 且 `!= -1` | 正在扩容，低 16 位 = 1 + 参与扩容的线程数 |
| `> 0` 且 `table != null` | 扩容阈值 |

实测四种取值：

```
=== sizeCtl 的四种取值
  刚 new 出来（未初始化）：sizeCtl = 0，table = null
  → 此时 sizeCtl 存的是「初始化容量」，不是阈值

  首次 put 后：sizeCtl = 12，table.length = 16
  → 16 容量对应阈值 12，等于 n - (n >>> 2) = 16 - 4

  new ConcurrentHashMap<>(100) 之后：sizeCtl = 256
  首次 put 后：table.length = 256

  扩容进行中的 sizeCtl（4 个线程并发写 200 万条，边写边采样）：
    采样: 扩容中(负值) 159,652 次 / 阈值(正值) 10,632 次 / 初始化 -1 0 次
    一个负值样本 = -2146369531，低 16 位 = 5（= 1 + 参与扩容的线程数）
    观测到的最大参与线程数 = 4
    最终 table.length = 1,048,576
```

几个细节：

**阈值是 `n - (n >>> 2)`，即 0.75 倍。** 16 的容量对应 12，这是 `loadFactor` 0.75 的硬编码版本——`ConcurrentHashMap` 不让你改 loadFactor，构造函数里的 `loadFactor` 参数只是为了兼容旧 API。

**`new ConcurrentHashMap<>(100)` 会分配 256。** 构造函数算的是 `tableSizeFor(1.0 + initialCapacity / loadFactor)` = `tableSizeFor(134)` = 256——不是 `tableSizeFor(100)` 的 128。多留的是「100 条按 0.75 装载率需要 133 个槽」再加 1，不是凭空的余量。

**扩容中的负值 `-2146369531`**，低 16 位解出来是 `5`：

```java
-2146369531 & 0xFFFF   // = 5
```

`5` = 1 + 4，表示「4 个线程正在参与这次扩容」。采样到的最大参与线程数正好等于并发写入的线程数 4——**所有写线程都被拉进来帮忙搬迁了**。这就是 `-(1 + n)` 的编码：一个 int 同时表达「正在扩容」和「几个线程在扩」。

`resizeStamp(n)` 负责生成高位标记，把「表长度」和「线程数」拼进同一个 int：

```java
static final int resizeStamp(int n) {
    // numberOfLeadingZeros(16) = 27；| (1 << 15) = 32795
    return Integer.numberOfLeadingZeros(n) | (1 << (RESIZE_STAMP_BITS - 1));
}

// addCount 里左移 16 位，最高位变 1 成为负数
int rs = resizeStamp(n) << RESIZE_STAMP_SHIFT;   // n=16 → -2145714176
// 第一个扩容线程把 sizeCtl CAS 成 rs + 2，其余线程 CAS 成 sc + 1
```

`numberOfLeadingZeros(n)` 编码的是**表长度**（长度是 2 的幂，前导零个数唯一确定它），低 16 位放**线程数**。两者拼进一个 int，一个 CAS 就能同时改「谁在扩、几个人在扩」。

## 3. `putVal`：三条路径，没有全局锁

`putVal` 的主循环只有几十行，但分三条路径：

```java
final V putVal(K key, V value, boolean onlyIfAbsent) {
    int hash = spread(key.hashCode());
    for (Node<K,V>[] tab = table;;) {
        Node<K,V> f; int n, i, fh;
        if (tab == null || (n = tab.length) == 0)
            tab = initTable();
        else if ((f = tabAt(tab, i = (n - 1) & hash)) == null) {
            // 路径 1：空桶，CAS 写入，不加锁
            if (casTabAt(tab, i, null, new Node<K,V>(hash, key, value)))
                break;
        }
        else if ((fh = f.hash) == MOVED)
            // 路径 3：这个桶已迁走，帮忙搬迁
            tab = helpTransfer(tab, f);
        else {
            // 路径 2：桶非空，锁桶头
            synchronized (f) {
                ...
            }
        }
    }
    addCount(1L, binCount);
}
```

**路径 1：空桶用 CAS。** 源码注释直白写着 `no lock when adding to empty bin`。实测空桶占比：

```
=== putVal 的三条路径
  table 长度 32，空桶 31 个
  → 往空桶写走 casTabAt，不加锁
```

刚 put 了一个键，32 个桶里 31 个是空的。**绝大多数插入都是路径 1**——这意味着 `ConcurrentHashMap` 的写操作在低冲突时几乎无锁。

**路径 2：桶非空时 `synchronized (f)`。** 锁的是**桶的头节点**，不是整张表。所以并发写不同桶完全互不阻塞。

注意里面的双重检查：

```java
synchronized (f) {
    if (tabAt(tab, i) == f) {   // 锁住之后重新确认桶头没变
        ...
    }
}
```

为什么需要？因为在拿到锁之前，桶头可能已经被别的线程换掉（扩容搬迁、或者树化）。**先锁再验，是 `synchronized` 配合无锁读的固定套路。**

**路径 3：`hash == MOVED(-1)` 说明这个桶已经迁走了。** 此时当前线程不是等待，而是调 `helpTransfer` **一起去搬迁**。这是 `ConcurrentHashMap` 最妙的设计之一——扩容不是「停下来搬完再继续」，而是「谁碰上谁帮忙」。

`spread()` 做 hash 扰动，让高位也参与索引计算：

```java
static final int spread(int h) {
    return (h ^ (h >>> 16)) & HASH_BITS;   // HASH_BITS = 0x7fffffff
}
```

`& HASH_BITS` 保证结果非负——负数被 `MOVED(-1)`、`TREEBIN(-2)`、`RESERVED(-3)` 占用了。

## 4. 并发计数：`CounterCell` 分散热点

`size()` 不是维护一个 `AtomicInteger`，而是 `baseCount` + 一个 `CounterCell[]`。原因是**所有线程 CAS 同一个计数器会造成严重争用**。

实测这个设计的效果：

```
=== size() 的弱一致性
  单线程写满 100 条后 size() = 100
  baseCount = 100，counterCells = null
  → 无竞争时只更新 baseCount，不分配 CounterCell 数组

  8 线程并发写 1000000 条之后：
    baseCount = 789        （每次运行不同，实测 389~789）
    counterCells 长度 = 8
    size() = 1000000（= baseCount + 所有 cell 之和）
```

**无竞争时 `counterCells` 是 `null`**，所有更新都打在 `baseCount` 上，一次 CAS 搞定，零额外开销。

**有竞争时数组才被分配**，长度最多到 `NCPU`（`fullAddCount` 里 `n >= NCPU` 就不再扩）。每个线程按 `ThreadLocalRandom.getProbe()` 挑一个 cell，把热点打散。最终 `baseCount` 只留了几百（实测 389~789），其余 99.9% 的增量分散在 8 个 cell 里。

`CounterCell` 还加了 `@Contended`：

```java
@jdk.internal.vm.annotation.Contended static final class CounterCell {
    volatile long value;
}
```

**填充到独占一个缓存行**，避免两个 cell 落在同一行上互相失效（伪共享）。这是从 `LongAdder` / `Striped64` 搬过来的做法。

**代价是 `size()` 变成弱一致**：求和过程没有全局锁，遍历 cell 时别的线程可能正在改。所以文档说 `size()` 是「估计值」——它不是快照，是「求和那一瞬间的近似」。

`mappingCount()` 返回 `long`，比 `size()` 更该用（`size()` 超过 `Integer.MAX_VALUE` 会截断）。

## 5. `computeIfAbsent`：靠占位节点防重复

这是很多人踩过的坑：`computeIfAbsent` 的映射函数会不会被多个线程同时执行？

源码用了一个专门的 `ReservationNode`：

```java
else if ((f = tabAt(tab, i = (n - 1) & h)) == null) {
    Node<K,V> r = new ReservationNode<K,V>();
    synchronized (r) {
        if (casTabAt(tab, i, null, r)) {   // 先把占位节点塞进桶
            Node<K,V> node = null;
            try {
                if ((val = mappingFunction.apply(key)) != null)
                    node = new Node<K,V>(h, key, val);
            } finally {
                setTabAt(tab, i, node);     // 计算完再换成真实节点
            }
        }
    }
}
```

流程是：**先 CAS 一个占位节点进桶 → 计算 → 换成真实节点**。其他线程看到桶里是 `ReservationNode`（hash = `RESERVED` = -3），会走 `synchronized` 分支等锁，而不是也去计算。

实测：

```
=== computeIfAbsent 在并发下会不会重复执行
  第 1 轮：16 线程并发 computeIfAbsent，映射函数执行了 1 次
  第 2 轮：16 线程并发 computeIfAbsent，映射函数执行了 1 次
  第 3 轮：16 线程并发 computeIfAbsent，映射函数执行了 1 次
```

三次都是 1 次。

**但有个已知陷阱**：映射函数**不能**在里面再改同一个 map，否则会抛 `IllegalStateException("Recursive update")`。源码里有明确的检查：

```java
if (pred.next != null)
    throw new IllegalStateException("Recursive update");
```

上面这个 `pred.next != null` 检查是「同线程重入」的兜底：映射函数内部又往同一个桶插了节点，`pred.next` 就被改掉了，说明有递归更新，抛异常。真正让别的线程不重复计算的不是它——是 `ReservationNode`：别的线程读到 `RESERVED(-3)` 的桶，会阻塞在 `synchronized (r)` 上，等第一个线程算完、把桶换成真实节点后，`tabAt(tab, i) == f` 已经不成立，它直接跳出重试，不会执行映射函数。

## 6. 扩容：谁碰上谁帮忙

`transfer` 把旧表按 `stride` 分片，每个线程领一段搬。分片大小：

```java
if ((stride = (NCPU > 1) ? (n >>> 3) / NCPU : n) < MIN_TRANSFER_STRIDE)
    stride = MIN_TRANSFER_STRIDE;   // 最小 16
```

**至少 16 个桶一段**，避免线程太多导致每段太小、调度开销超过搬迁本身。

搬迁时每个桶分两类：`hash & n == 0` 留在低位，否则去高位。这是「容量翻倍」时能均匀拆分的前提——新容量是旧容量的 2 倍，多出来的那一位正好决定去留。

**这里有个我实测出来的反直觉现象**：

```
每条实验重复 5 次，看最终 table.length 的分布
   1 线程：4194304 4194304 4194304 4194304 4194304
   2 线程：1048576 1048576 2097152 2097152 2097152
   4 线程：1048576 2097152 2097152 1048576 1048576
   8 线程：1048576 1048576 1048576 2097152 1048576
  16 线程：4194304 4194304 2097152 2097152 2097152

参照：200 万条在 loadFactor 0.75 下，理论最小容量 = 2^22 = 4194304
      （2000000 / 0.75 = 2666666，向上取 2 的幂）
```

**同样写 200 万条，1 线程稳定得到 4194304（理论值），多线程却在 1048576~4194304 之间浮动。**

原因在 `addCount` 的参数 `check`。源码注释原话：

```java
 * @param check if < 0, don't check resize, if <= 1 only check if uncontended
```

而 `putVal` 传进去的就是 `binCount`——**空桶路径的 `binCount` 是 0**：

```java
else if ((f = tabAt(tab, i = (n - 1) & hash)) == null) {
    if (casTabAt(tab, i, null, new Node<K,V>(hash, key, value)))
        break;                   // binCount 保持 0
}
...
addCount(1L, binCount);
```

`addCount` 里的分支：

```java
if ((cs = counterCells) != null ||
    !U.compareAndSetLong(this, BASECOUNT, b = baseCount, s = b + x)) {
    ...
    if (check <= 1)
        return;          // 空桶写入 + counterCells 已分配 → 直接返回，不检查扩容
    s = sumCount();
}
```

**两个条件同时成立才会跳过扩容检查**：`counterCells` 已经分配（说明有多线程竞争过），且这次写入的 `binCount <= 1`（空桶，或桶里只有 1 个节点）。单线程时 `counterCells` 恒为 `null`，走 `baseCount` 的 CAS 成功分支，永远不跳过——所以 1 线程总能扩到理论容量。

实测这个因果，8 线程写 200 万条时 `binCount` 的真实分布：

```
8 线程 2,000,000 条 → 最终容量 1,048,576,size 2000000,装载因子 1.91,sizeCtl 786432
  binCount=0 空桶       768,162 ( 38.4%)  → 跳过扩容检查
  binCount=1 桶长 1   1,227,965 ( 61.4%)  → 跳过扩容检查
  binCount>=2 桶长>=2     3,873 (  0.2%)  → 唯一会检查扩容的写入
```

**99.8% 的写入根本不检查扩容。** `sizeCtl` 停在 786432（1M 表的阈值），而 size 已经是 200 万——装载因子 1.91。

对比单线程：200 万条全部落在空桶（`binCount=0`），但 `counterCells` 为 `null`，走的是 `baseCount` CAS 成功分支，不经过那个 `return`，所以每次都检查，最终精确扩到 4194304。

换句话说：**扩容是「尽力而为」，不是「保证达标」**。并发写入的 `binCount` 集中在 0 和 1，恰恰是跳过扩容检查的那两档。JDK 不打算修——桶是链表/红黑树，装载因子超了也不会像开放寻址那样退化成 O(n)。

**那查询会变慢吗？会一点。** 公平对照：同样 200 万条，A 组用 8 线程并发写入（容量自然停在 1M），B 组单线程写入（精确扩到 4M），同一批 20 万个 key，预热 5 轮后交错计时 15 轮取中位数，连跑 4 次：

```
  A 并发(8线程) 容量 1,048,576  装载因子 1.91  最长桶 2  桶长>1 的桶 951,424
  B 单线程      容量 4,194,304  装载因子 0.48  最长桶 1  桶长>1 的桶         0

  第 1 次: A 11 ms  B  9 ms
  第 2 次: A 14 ms  B 13 ms
  第 3 次: A 17 ms  B 14 ms
  第 4 次: A 13 ms  B 13 ms
```

**A 组 4 次里一次都没快过 B 组**，平均慢约 12%，单次幅度 0~20%。所以容量偏小确实有代价，但不大——原因看桶长就懂：1M 表最长桶只有 2，95 万个桶各塞 2 个节点，每次 `get` 多一次指针跳转和一次 `equals`；同时数组只有 1M 个引用（约 8 MB），比 4M 表（约 32 MB）小、缓存命中率更高。**两个效应部分抵消**，净结果是小幅变慢。

这也说明：`ConcurrentHashMap` 的桶是链表/红黑树，装载因子超了不会像开放寻址那样退化成 O(n)。容量偏小的代价是**每次查询多一跳**，不是灾难。

（我先后测出过「1M 更快」和「1M 慢 30%」，都是 JIT 未预热 + 顺序计时造成的假象。加了预热、交错计时、多轮取中位数后才稳定下来——性能数字必须这样测才有意义。）

**所以结论是**：`ConcurrentHashMap` 的最终容量是「够用就好」，不保证等于理论最小值。并发写入时绝大多数 `put` 的 `binCount <= 1`，不触发扩容检查。**已知数据量时用 `new ConcurrentHashMap<>(expectedSize)` 在构造时定好容量**，别指望它运行中自己扩到位。

## 7. 三个设计取舍

**1. 用 CAS 而不是锁做无竞争路径。** 空桶 CAS、`baseCount` CAS、`sizeCtl` CAS，三条无锁快路径覆盖了绝大多数操作。只有桶冲突时才 `synchronized`。

**2. `synchronized` 而不是 `ReentrantLock`。** 每个桶一个锁的话，几百万个桶就要几百万个锁对象——内存不可接受。用**桶头节点本身当锁**，零额外对象。争用低时 JVM 把它优化成轻量级锁，进出临界区只是一次 CAS（偏向锁在 JDK 15 废弃、JDK 18 起默认关闭，JDK 21 里已经没有了）。

**3. 状态压进一个 int。** `sizeCtl` 同时是「容量 / 阈值 / 扩容标记 / 扩容线程数」，`ctl` 在 `ThreadPoolExecutor` 里也是同样的套路（运行状态 + 线程数打包进一个 int）。**一个 volatile 字段能原子更新的信息量，比多个字段加锁多得多。**

## 8. 常见误区

1. **「`sizeCtl` 就是扩容阈值」**。它只在 `table != null` 且非负时才是阈值。初始化前它是容量，扩容时是负数。
2. **「写操作全程加锁」**。空桶是 CAS 无锁的，非空桶只锁一个桶头，扩容时其他线程帮忙而不阻塞。
3. **「`size()` 是精确值」**。并发写入时是弱一致的估计值。要精确计数用 `LongAdder` 或 `mappingCount()`。
4. **「`computeIfAbsent` 的映射函数可能被多次执行」**。靠 `ReservationNode` 占位，同一 key 只执行一次。但函数内不能递归改同一个 map。
5. **「容量一定等于 `size / 0.75` 向上取整」**。多线程写入时可能更小，实测 8 线程下 1M 装 200 万条（装载因子 1.91）。
6. **「树化阈值是桶内 8 个就转红黑树」**。还要 `table.length >= MIN_TREEIFY_CAPACITY(64)`，否则优先扩容而不是树化。

## 9. 重点总结

1. **`sizeCtl` 是状态机**：`0` 未初始化、正数在未初始化时是容量 / 初始化后是阈值、`-1` 正在初始化、其他负数是扩容中（低 16 位 = 1 + 线程数）。
2. **`putVal` 三条路径**：空桶 CAS 无锁、非空桶锁桶头、`hash == MOVED` 时帮忙搬迁。
3. **计数用 `baseCount` + `CounterCell[]`**：无竞争不分配数组，有竞争才分散热点；代价是 `size()` 弱一致。
4. **`computeIfAbsent` 靠 `ReservationNode` 占位**保证映射函数只执行一次，16 线程实测三次都是 1 次。
5. **扩容是多线程分片协助**，`stride` 最小 16；但**并发写入时 99.8% 的 `put` 的 `binCount <= 1`，不触发扩容检查**，最终容量可能远小于理论值（实测 1M 装 200 万条，装载因子 1.91；`get` 慢约 12%）。已知数据量就用 `new ConcurrentHashMap<>(expectedSize)` 预分配。
6. **状态压进一个 int** 是 `ConcurrentHashMap` 和 `ThreadPoolExecutor` 共同的套路，值得记住。

## 10. 参考

- JDK 21 源码：`java.base/java/util/concurrent/ConcurrentHashMap.java`（本机 `$JAVA_HOME/lib/src.zip`）
- [JEP 155: Concurrency Updates](https://openjdk.org/jeps/155)（引入 `ConcurrentHashMapV8`）
- [OpenJDK ConcurrentHashMap 源码](https://github.com/openjdk/jdk21u/blob/master/src/java.base/share/classes/java/util/concurrent/ConcurrentHashMap.java)
- 本站：[Java 四种锁跑了一遍：synchronized、ReentrantLock、StampedLock、读写锁](/2026/11/java-locks/)
- 本站：[Java 21 虚拟线程：它提升的是等待的并发度，不是 CPU 吞吐](/2026/11/virtual-threads/)
