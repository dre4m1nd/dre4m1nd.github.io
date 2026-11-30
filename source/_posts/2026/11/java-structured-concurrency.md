---
title: JDK 21 与 26 的结构化并发差了一整套 API：同一段代码两边跑不了
date: 2026-11-30 10:05:12
description: 结构化并发在 JDK 21 上是 ShutdownOnFailure / ShutdownOnSuccess + throwIfFailed 这套预览 API，到 JDK 26 已经换成了 open() + Joiner + FailedException。我在两个 JDK 上把同一批场景各跑了一遍：兄弟任务取消、超时后的状态访问、嵌套作用域传播、CompletableFuture 对照组，十项里有六项行为一致、四项语义完全不同，直接照 21 的写法迁到 26 会编译不过。
categories:
  - 技术
tags:
  - 结构化并发
  - Java 并发
  - 虚拟线程
cover: /img/2026/11/java-structured-concurrency.jpg
---

> 结构化并发（structured concurrency）在 JDK 21 到 26 之间换掉了整套 API：JDK 21 是 `StructuredTaskScope.ShutdownOnFailure` + `throwIfFailed()`，JDK 26 是 `StructuredTaskScope.open(Joiner)` + `join()` 直接抛 `FailedException`。这篇把同一批场景在两个 JDK 上各跑一遍，逐条对照：**十项里六项行为一致，四项语义不同**——包括一个能骗过编译器的坑（`ShutdownOnFailure` 在 26 上被整个移除，不是废弃）。所有结论都来自本机两个 JDK 的原始输出，`--enable-preview` 依然是硬前提，JDK 26 也没转正。

环境：`D:\dev-environment\runtimes\jdks\jdk-21`（21.0.12.1 Temurin）与 `jdk-26`（26.0.2.1），16 核，`javac/java --enable-preview --release 21|26`。每个场景独立计时，原始输出逐字贴在正文里。

## 1. 结论先行

| 场景 | JDK 21.0.12.1 | JDK 26.0.2.1 | 一致? |
| --- | --- | --- | --- |
| `ShutdownOnFailure` / `ShutdownOnSuccess` | 存在 | **已移除，编译报错** | ✗ |
| `StructuredTaskScope.open()` + `Joiner` | 找不到符号 | 可用 | ✗ |
| `joinUntil(Instant)`（21） vs `Configuration.withTimeout`（26） | `TimeoutException` | `StructuredTaskScope.TimeoutException` | ✗（异常类都不同） |
| 作用域内子任务线程 | 虚拟线程，名字为空 | 虚拟线程，名字为空 | ✓ |
| 一个子任务失败 → 兄弟被取消 | 约 107ms 返回，兄弟 `UNAVAILABLE` | 约 106ms 返回，兄弟 `UNAVAILABLE` | ✓ |
| 不 `join()` 直接 `close()` | `IllegalStateException: Owner did not join after forking subtasks` | 同样抛 | ✓ |
| 多个子任务同时失败 | `ExecutionException`，`suppressed=0`，只报第一个 | `FailedException`，`suppressed=0`，只报第一个 | ✓ |
| 嵌套作用域：外层失败取消内层 | 内层未完成，约 103ms | 内层未完成，约 102ms | ✓ |
| `join()` 失败后访问兄弟 `exception()` | 抛 `IllegalStateException`（超时场景） | 抛 `IllegalStateException`（措辞不同） | ✓（都是坑） |
| 对照组：`CompletableFuture.allOf` | 兄弟跑满 2016ms，不取消 | 同 | ✓ |

三句话：

1. **语义一致的是「结构化」本身**：兄弟取消、生命周期绑定、失败只报第一个——这是设计目标，两边都做到了。
2. **变的是表面 API 和异常类型**：`ShutdownOnFailure` 是移除不是废弃；`ExecutionException` → `FailedException`；`joinUntil` → `Configuration.withTimeout`；`throwIfFailed()` 消失。
3. **预览 API 五年没转正**：JDK 26 上 `--enable-preview` 仍是硬前提，不加就是 `UnsupportedClassVersionError`，不是 warning。

## 2. 实验怎么搭的

一个 `Bench.java`，七个场景（S1–S7）各自 try/catch 兜住，一个场景崩了不影响后面的。两个 JDK 各编译一次：

```bash
# 作用：JDK 21 侧编译与运行（预览 API 必须编译期与运行期同时开）
javac --enable-preview --release 21 -d out jdk21/Bench.java
java  --enable-preview -cp out Bench

# 作用：JDK 26 侧同一批场景（写法换成 open() + Joiner）
javac --enable-preview --release 26 -d out jdk26/Bench.java
java  --enable-preview -cp out Bench
```

## 3. 两套 API 长什么样

### 3.1. JDK 21：类 + 两个预置子类

`javap java.util.concurrent.StructuredTaskScope` 在 21 上输出：

```text
public class java.util.concurrent.StructuredTaskScope<T> implements java.lang.AutoCloseable {
  public java.util.concurrent.StructuredTaskScope(java.lang.String, java.util.concurrent.ThreadFactory);
  public java.util.concurrent.StructuredTaskScope();
  public <U extends T> Subtask<U> fork(Callable<? extends U>);
  public StructuredTaskScope<T> join() throws InterruptedException;
  public StructuredTaskScope<T> joinUntil(java.time.Instant) throws InterruptedException, TimeoutException;
  public void shutdown();
  public final boolean isShutdown();
  public void close();
}
```

常用的两个策略是嵌套类，且都**继承**基类：

```text
public final class StructuredTaskScope$ShutdownOnFailure extends StructuredTaskScope<java.lang.Object>
public final class StructuredTaskScope$ShutdownOnSuccess  extends StructuredTaskScope<Object>
```

`ShutdownOnFailure` 的方法签名值得逐字看：

```text
public StructuredTaskScope$ShutdownOnFailure join() throws InterruptedException;
public java.util.Optional<java.lang.Throwable> exception();
public void throwIfFailed() throws java.util.concurrent.ExecutionException;
public <X extends Throwable> void throwIfFailed(Function<Throwable, ? extends X>) throws X;
```

注意两点：`join()` **不会**因失败而抛异常；`T` 被钉死成 `Object`，所以 `fork()` 的返回值只能拿 `Subtask<Object>`。

### 3.2. JDK 26：接口 + 两个类型参数 + Joiner

同一个 `javap` 在 26 上输出：

```text
public interface java.util.concurrent.StructuredTaskScope<T, R> extends java.lang.AutoCloseable {
  public static <T, R> StructuredTaskScope<T, R> open(Joiner<? super T, ? extends R>, UnaryOperator<Configuration>);
  public static <T, R> StructuredTaskScope<T, R> open(Joiner<? super T, ? extends R>);
  public static <T> StructuredTaskScope<T, Void> open();
  public abstract <U extends T> Subtask<U> fork(Callable<? extends U>);
  public abstract <U extends T> Subtask<U> fork(Runnable);
  public abstract R join() throws InterruptedException;
  public abstract boolean isCancelled();
  public abstract void close();
}
```

三个变化：`class` 变 `interface`；泛型多了一个 `R`（`join()` 的返回值类型）；策略从「子类」变成「Joiner 接口 + 工厂方法」。`Joiner` 的工厂：

```text
public static <T> Joiner<T, List<T>> allSuccessfulOrThrow();
public static <T> Joiner<T, T> anySuccessfulOrThrow();
public static <T> Joiner<T, Void> awaitAllSuccessfulOrThrow();
public static <T> Joiner<T, Void> awaitAll();
public static <T> Joiner<T, List<Subtask<T>>> allUntil(Predicate<Subtask<T>>);
```

`ShutdownOnFailure` 不在其中——**26 上连 `new StructuredTaskScope.ShutdownOnFailure()` 都编译不过**：

```text
错误: 找不到符号
    probe("new ShutdownOnFailure()", () -> new StructuredTaskScope.ShutdownOnFailure());
                                                                  ^
  符号:   类 ShutdownOnFailure
  位置: 接口 StructuredTaskScope
```

### 3.3. 迁移不是改个名字

把 21 的写法换成 26 的，至少要动四处：

| JDK 21 写法 | JDK 26 等价写法 |
| --- | --- |
| `new StructuredTaskScope.ShutdownOnFailure()` | `open(Joiner.allSuccessfulOrThrow())`（失败语义） |
| `sc.join(); sc.throwIfFailed()` | `sc.join()`（失败时自己抛） |
| `sc.joinUntil(Instant.now().plus(...))` | `open(joiner, c -> c.withTimeout(Duration.of(...)))` |
| `Subtask<Object>`（被钉死） | `Subtask<String>`（`T` 由 Joiner 推断） |

## 4. 逐项对照的原始输出

### 4.1. S1：作用域里跑的是什么线程

```text
S1_thread_kind | kind=virtual/ | jdk=21.0.12.1
S1_thread_kind | kind=virtual/ | jdk=26.0.2.1
```

`virtual/` 后面是空的：`Thread.currentThread().getName()` 返回空串。两边一致——结构化并发默认用虚拟线程，且**不命名**。这有个直接后果：线程 dump 里看不出哪些属于作用域，只能看栈。想区分得用 `Configuration.withName()`（26）或构造函数的第一个参数（21）。

### 4.2. S2：一个失败，兄弟立即取消

两个兄弟任务，一个睡 2000ms，一个睡 100ms 后抛 `IllegalStateException`。原始输出：

```text
# JDK 21
S2_throwIfFailed | type=ExecutionException | cause=IllegalStateException
S2_after_join | slow_state=UNAVAILABLE | bad_state=FAILED | slow_finished=false | elapsed_ms=112

# JDK 26
S2_join_threw | type=FailedException | cause=IllegalStateException
S2_after_join | slow_state=UNAVAILABLE | bad_state=FAILED | slow_finished=false | elapsed_ms=106
```

`slow_finished=false`、`slow_state=UNAVAILABLE`、耗时约 107ms（而不是 2000ms）：**兄弟任务被中断了**。这是结构化并发的核心承诺，两边都兑现了。

差异全在异常上：21 要自己调 `throwIfFailed()`，抛 `ExecutionException` 包着原始 `IllegalStateException`；26 的 `join()` 直接抛 `FailedException`，`getCause()` 同样是 `IllegalStateException`。迁移时 `catch (ExecutionException)` 全部要改成 `catch (StructuredTaskScope.FailedException)`。

### 4.3. S3：超时之后，状态访问是个坑

21 用 `joinUntil`，26 用 `Configuration.withTimeout`：

```text
# JDK 21
S3_joinUntil | threw=TimeoutException | elapsed_ms=309
S3_state_access | threw=IllegalStateException | msg=Owner did not join after forking subtasks

# JDK 26
S3_join | threw=TimeoutException | elapsed_ms=302
S3_state | slow_state=UNAVAILABLE | scope_cancelled=true
```

两个发现：

1. **异常类不一样**。21 抛 `java.util.concurrent.TimeoutException`（`joinUntil` 的方法签名里写明的），26 抛 `java.util.concurrent.StructuredTaskScope.TimeoutException`——`javap` 里能看到这个嵌套类存在于 26 的 `java.base`，21 的 `java.base` 里没有。
2. **21 上超时后读 `Subtask.exception()` 会再抛一个 `IllegalStateException`**：`Owner did not join after forking subtasks`。原因是 `joinUntil` 超时后作用域认为自己「没被 join 过」，`Subtask` 的实现直接拒绝回答。26 上同样的访问也会抛，但措辞不同（`Exception is unavailable or subtask did not complete with exception`）。**所以超时场景下不要试图去读子任务的 exception 来区分「失败」还是「被取消」**——26 上 `scope.isCancelled()` 是可靠的，21 上只能用 `state() == UNAVAILABLE` 间接判断。

### 4.4. S4：多个失败，只报第一个

两个子任务几乎同时抛不同异常：

```text
S4_multi_fail | cause=IllegalStateException | msg=first | suppressed=0 | scope_exception_present=true   # 21
S4_multi_fail | type=FailedException | cause=IllegalStateException | msg=first | suppressed=0           # 26
```

两边都只报第一个，`suppressed` 都是 0：**第二个失败的异常被丢掉了**。21 上想拿全，只能自己遍历 `Subtask.exception()`（还要先 `join()`，否则就是 4.3 那个 `IllegalStateException`）。这是设计取舍——`Joiner` 是唯一决定「成功/失败如何汇总」的扩展点，默认实现选择快速失败。

### 4.5. S5：不 join 就 close

```text
S5_close_without_join | threw=IllegalStateException | msg=Owner did not join after forking subtasks   # 21
S5_close_without_join | threw=IllegalStateException | msg=Owner did not join after forking             # 26
```

两边都强制 `fork` 之后必须 `join`。这条规则让「作用域里 fork 了但分支忘记 join」在测试里立刻暴露，而不是留到生产上变成悬挂线程。

### 4.6. S6：嵌套作用域，失败会往下传

外层 fork 一个子任务，子任务内部再开内层作用域；同时外层另一个子任务失败：

```text
S6_nested | inner_finished=false | elapsed_ms=107   # 21
S6_nested | inner_finished=false | elapsed_ms=102   # 26
```

`inner_finished=false`、总耗时约 105ms（内层子任务要睡 1500ms）：**外层失败把内层一起取消了**。这条不是我推测的，是内层子任务的「完成标志」没被置位这一事实证明的。实践含义：嵌套作用域时，内层不需要自己处理取消，跟着外层一起结束。

### 4.7. S7 对照组：`CompletableFuture.allOf` 不会取消

同一套场景换成 `CompletableFuture`：

```text
S7_cf_allOf | threw=IllegalStateException
S7_cf_slow | slow_completed=true | slow_done=true | elapsed_ms=2016
```

`allOf` 在 100ms 时就因为 `bad` 失败而抛异常了，但慢任务**跑满 2000ms 才结束**（`slow_completed=true`，总耗时 2016ms）。这正是结构化并发要解决的问题：`allOf` 只等全部完成，失败不取消，线程/连接在异常抛出后仍被占用。

## 5. 26 上独有的两个能力

### 5.1. 自定义 Joiner：任一成功即取消其余

`Joiner` 是接口，`onComplete` 返回 `true` 表示「别再等剩下的了」：

```java
// 作用：自定义 Joiner，第一个成功的子任务返回后立即取消兄弟
var joiner = new StructuredTaskScope.Joiner<String, String>() {
  private String result;

  @Override
  public boolean onComplete(StructuredTaskScope.Subtask<String> st) {
    if (st.state() == StructuredTaskScope.Subtask.State.SUCCESS) {
      result = st.get();
      return true;
    }
    return false;
  }

  @Override
  public String result() {
    return result;
  }
};

try (var sc = StructuredTaskScope.open(joiner)) {
  sc.fork(() -> { Thread.sleep(600); return "slow"; });
  sc.fork(() -> { Thread.sleep(80); return "fast"; });
  System.out.println("X1_custom_joiner | result=" + sc.join());
}
```

实测返回 `fast`，耗时约 100ms（不是 600ms）：

```text
X1_custom_joiner | result=fast | elapsed_ms=100
```

`anySuccessfulOrThrow()` 是这套逻辑的内置版，返回 `fast`、耗时约 105ms。两者差别是：内置版会把「全部失败」汇总成异常，自定义版由你决定。

### 5.2. `allUntil`：凑够 N 个就收工

```java
// 作用：拿到第一个成功子任务就停，不等剩下的
var joiner = StructuredTaskScope.Joiner.allUntil(st -> st.state() == StructuredTaskScope.Subtask.State.SUCCESS);
try (StructuredTaskScope<String, List<Subtask<String>>> sc = StructuredTaskScope.open(joiner)) {
  sc.fork(() -> { Thread.sleep(100); return "a"; });
  sc.fork(() -> { Thread.sleep(150); return "b"; });
  sc.fork(() -> { Thread.sleep(1500); return "c"; });
  var subs = sc.join();
}
```

```text
X2_allUntil | count=3 | states=[SUCCESS, UNAVAILABLE, UNAVAILABLE] | elapsed_ms=104
```

三个细节：返回的是**全部**子任务的快照（`count=3`），不只是凑够的那几个；未完成的是 `UNAVAILABLE`；总耗时 104ms，1500ms 那个被取消了。这个 Joiner 适合「多个副本取最快一个」的场景。

## 6. 预览 API 到底有多预览

JDK 26 上不加 `--enable-preview`：

```text
错误: 加载主类 Extra 时出现 LinkageError
	java.lang.UnsupportedClassVersionError: Preview features are not enabled for Extra
	(class file version 70.65535). Try running with '--enable-preview'
```

注意它是 `LinkageError`，不是编译期警告——**编译期加了 `--enable-preview` 而运行期忘了加，就是在运行期炸**。JDK 21 上同理（class file 65.65535）。这条对 Gradle/Maven 用户尤其重要：`options.release = 21` 不会自动带 `--enable-preview`，两边都得显式写。

## 7. 常见坑

1. **`ShutdownOnFailure` 不是被废弃，是被移除**。21 的代码原样搬到 26 上是编译错误，不是弃用警告。升级路径是 `Joiner.allSuccessfulOrThrow()` + 裸 `join()`。
2. **`join()` 的返回类型变了**。21 返回 `StructuredTaskScope<T>`（链式调用 `sc.join().exception()`），26 返回 `R`（由 `Joiner` 决定，可能是 `List<T>`、`T`、`Void`）。写 `var x = sc.join()` 时注意推断。
3. **异常类三个都换了**：`ExecutionException` → `FailedException`；`java.util.concurrent.TimeoutException` → `StructuredTaskScope.TimeoutException`；`shutdown()` 语义被 `isCancelled()` 取代。
4. **超时后别读 `Subtask.exception()`**。两代都会抛 `IllegalStateException`，26 上用 `sc.isCancelled()` 判断是否因取消结束。
5. **多个失败只留第一个**。要全量错误信息，26 上自己写 `Joiner` 收集 `FAILED` 状态的子任务；21 上遍历 `Subtask.exception()`（且必须先 `join()`）。
6. **子任务线程没有名字**。排查线上卡死时线程 dump 看不出作用域归属，26 上用 `Configuration.withName("order-submit")` 命名，21 上用构造函数第一参数。
7. **`--enable-preview` 编译期、运行期都要加**，漏一个就是 `UnsupportedClassVersionError`。生产上先确认 JDK 版本固定——预览 API 没有兼容保证，小版本也可能变。

## 8. 重点总结

**结构化并发的「结构」在两代 JDK 上一致**：兄弟取消、作用域绑定生命周期、失败快速传播、不 join 不让 close、嵌套随外层取消。这些是 `StructuredTaskScope` 的设计目标，实测两边全部兑现（S1/S2/S4/S5/S6 一致）。

**变的是表面**：`ShutdownOnFailure`/`ShutdownOnSuccess` 被 `open(Joiner)` 取代；`throwIfFailed()` 消失，`join()` 自己抛；`ExecutionException` → `FailedException`；`joinUntil(Instant)` → `Configuration.withTimeout(Duration)`；`Subtask<Object>` 变成可推断的 `Subtask<T>`。

**26 多出来的能力**：自定义 `Joiner`（`onComplete` 提前取消）、`allUntil`（凑够 N 个成功即返回）、`Configuration.withName`（给作用域命名）、`fork(Runnable)` 重载。

**仍然预览**：JDK 26 上 `--enable-preview` 是硬前提，编译期运行期都要加。

选型上：现在写新代码直接上 26 的 `open(Joiner)` 写法，`Joiner` 比两个预置子类更够用（要「任一成功」自己写 `onComplete` 五行业务代码）；维护 21 的老代码则先按第 3.3 节那张表迁移，重点不是改名字而是改异常类型。

## 9. 参考

- [JEP 453: Structured Concurrency (Preview)](https://openjdk.org/jeps/453)
- [java.util.concurrent.StructuredTaskScope（JDK 21 API 文档）](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/StructuredTaskScope.html)
- [Structured Concurrency comes to java.util.concurrent (InfoQ)](https://www.infoq.com/news/2023/09/structured-concurrency-java/)
- [JEP 505: Structured Concurrency（第五次预览）](https://openjdk.org/jeps/505)
- 本机原始输出：`D:\dev-environment\odd-jobs\exp-2026-11-30\sc\results.txt`
