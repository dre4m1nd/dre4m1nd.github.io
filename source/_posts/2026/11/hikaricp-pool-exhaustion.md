---
title: HikariCP 连接池耗尽实测：池不是被慢 SQL 占满的，是被「事务里等外部 IO」占满的
date: 2026-11-30 10:26:18
description: maximumPoolSize=5、connectionTimeout=2000ms 下跑了四组：20 并发抢 5 连接、5 个事务各做 3 秒外部 IO、REQUIRES_NEW 嵌套事务一个线程占两个连接、借连接不还。20 并发那组前 10 个成功、后 10 个在 2021ms 整批抛 SQLTransientConnectionException；事务内 IO 那组第 6 个纯查询线程等 2016ms 后同样超时，而事务本身顺利提交。
categories:
  - 技术
tags:
  - HikariCP
  - 连接池
  - MySQL
cover: /img/2026/11/hikaricp-pool-exhaustion.jpg
---

> 连接池耗尽很少是「SQL 太慢」造成的——慢 SQL 是均匀占用，池会平稳地排队。真正的杀手是**事务边界内等待外部 IO**：连接被事务持有，而事务在等一个和数据库无关的东西。这篇在 `maximumPoolSize=5`、`connectionTimeout=2000ms` 下跑四组实测：20 并发抢连接、5 个事务各做 3 秒外部 IO、`REQUIRES_NEW` 嵌套一个线程占两个连接、借连接不还触发泄漏检测。结论：**第 6 个请求不是「变慢」，是在 2016ms 整批抛 `SQLTransientConnectionException`，而占用连接的五个事务全部正常提交**——池满的时候，报错的是后来者，不是肇事者。

环境：JDK 21.0.12.1（Temurin），Spring Boot 3.5.7 的 `spring-boot-starter-jdbc`（HikariCP 为默认数据源），MySQL 8.4.7 跑在 `127.0.0.1:3307`（库 `hikari_lab`），16 核。池参数：`maximumPoolSize=5`、`minimumIdle=5`、`connectionTimeout=2000ms`、`leakDetectionThreshold=2500ms`。

## 1. 结论先行

| 场景 | 实测结果 |
| --- | --- |
| 20 并发、每个请求 `SELECT SLEEP(1)`、池=5 | 前 10 个成功（等待 1038–2145ms），后 10 个在 **2021ms** 整批抛 `SQLTransientConnectionException` |
| 单个事务内做 3 秒外部 IO | 事务 **正常提交**（3033ms），期间第 6 个纯查询线程等 2016ms 后超时 |
| 5 个事务各做 3 秒 IO，池=5 | 5 个事务全部 `ok`（3021–3036ms），第 6 个纯查询 **FAIL**，等待 2016ms |
| `REQUIRES_NEW`：5 线程 × 外层+内层各占 1 连接 | 3 个 `ok`（2567ms）、2 个 `FAIL`——**内层事务开不出来，外层已持有的连接不释放** |
| 借连接不还（`leakDetectionThreshold=2500ms`） | Hikari 的 `ProxyLeakTask` 打 WARN + 完整借用栈；归还后打「Previously reported leaked connection ... was returned」 |

三句话：

1. **池满时报错的是后来者**。肇事线程往往毫无感知——事务该提交提交、该返回返回，压力全部落在第 N+1 个请求上，而且失败时间是 `connectionTimeout` 的整数倍附近（实测 2016ms / 2021ms）。
2. **`connectionTimeout` 不是「查询超时」**。它只管「拿到连接」这一段；拿到之后的 `SLEEP(3)` 再久也不算超时。所以 2016ms 失败的那个线程，它的 SQL 一个字节都没发给 MySQL。
3. **嵌套事务是隐形连接放大器**。`REQUIRES_NEW` 要求挂起外层、另开一个连接，一个线程同时握两个；池大小是 5、并发是 5 时，第 5 个线程的内层事务直接开不出来。

## 2. 实验怎么搭的

一个 `App.java` 四个场景，全部打在同一台 MySQL 上。池配置：

```java
// 作用：刻意用小池，让耗尽在几百毫秒内复现
HikariConfig cfg = new HikariConfig();
cfg.setJdbcUrl("jdbc:mysql://127.0.0.1:3307/hikari_lab?useSSL=false&allowPublicKeyRetrieval=true");
cfg.setUsername("root");
cfg.setMaximumPoolSize(5);
cfg.setMinimumIdle(5);
cfg.setConnectionTimeout(2000);
cfg.setLeakDetectionThreshold(2500);
cfg.setPoolName("lab-pool");
```

事务用 Spring 的 `TransactionTemplate`（不引 Web，够表达语义）：

```java
// 作用：用编程式事务模板，避免起整个 Spring 应用
var tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
```

## 3. 基准：20 并发抢 5 连接

每个任务 `getConnection()` 后执行 `SELECT SLEEP(1)`，20 个线程同时开跑：

```text
== S1 池耗尽：20 并发 / maximumPoolSize=5 / connectionTimeout=2000ms
  t00 ok  wait=1095ms
  t01 ok  wait=1141ms
  t02 ok  wait=1039ms
  t03 ok  wait=2054ms
  t04 ok  wait=2054ms
  t05 ok  wait=1038ms
  t06 ok  wait=1047ms
  t07 ok  wait=2054ms
  t08 ok  wait=2099ms
  t09 ok  wait=2145ms
  t10 FAIL wait=2022ms SQLTransientConnectionException: lab-pool - Connection is not available, request timed out after 2005ms (total=5, active=5, idle=0, waiting=0)
  ... （t11–t19 同样）
  total=2148ms
```

数字说明几件事：

- **前 5 个几乎同时拿到**（1038–1141ms，即 `SLEEP(1)` 加一点开销）；**第 6–10 个排在第二轮**，等到 2054–2145ms，恰好是第一批归还之后的时刻。
- **第 11 个起整批失败**，等待时间全部落在 **2021–2022ms**——比 `connectionTimeout=2000` 多出的 20ms 是池内部调度开销。
- 异常信息自带现场：`total=5, active=5, idle=0, waiting=0`。看到这行就知道是池满了，不是 MySQL 挂了。

注意 `waiting=0`：这 10 个线程已经在超时前被移出等待队列，所以此刻的等待数是 0。**出问题的时候抓指标，看到的可能是已经恢复的假象。**

## 4. 真正的杀手：事务里等外部 IO

### 4.1. 单线程版本：事务顺利，别人全挂

一个事务里先 `UPDATE`，然后 `Thread.sleep(3000)`（模拟调第三方接口）：

```text
== S2 事务内做 3s 外部 IO（连接归还前被占满）
  got connection, update…
  IO done, tx commit
  tx elapsed=3033ms
  tx-t0 wait=3022ms
  tx-t1 wait=3036ms
  tx-t2 wait=3021ms
  tx-t3 wait=3021ms
  tx-t4 wait=3022ms
  plain-query FAIL wait=2016ms lab-pool - Connection is not available, request timed out after 2009ms (total=5, active=5, idle=0, waiting=0)
```

关键对比：**5 个干重活的事务全部 `ok`，唯一的纯查询线程失败**。这就是「池满时报错的是后来者」：肇事事务在 3 秒后正常提交，日志里连一行 WARN 都没有；受害者是一个只想 `SELECT 1` 的线程，等了 2016ms 然后拿异常。

### 4.2. 为什么事务比裸连接更糟

裸连接是 try-with-resources，语句一执行完就还。事务把连接的持有期拉长到**整个事务边界**：

```java
// 作用：事务边界内的等待全部算在连接持有期里
tx.executeWithoutResult(st -> {
  Connection c = DataSourceUtils.getConnection(ds);
  c.createStatement().executeUpdate("UPDATE t SET v = v WHERE id = 1");
  callThirdPartyApi();          // ← 3 秒，连接一直被这个事务握着
});
```

`REQUIRES_NEW` 那组更能说明问题：5 个线程各自外层拿一个连接（正好 5 个占满），300ms 后开内层事务，内层要第 6 个连接：

```text
== S3 REQUIRES_NEW：5 线程 x 外层+内层各占 1 连接，池=5（connectionTimeout=2000）
  t0 FAIL wait=2572ms org.springframework.transaction.CannotCreateTransactionException: Could not open JDBC Connection for transaction
  t1 ok wait=2575ms
  t2 ok wait=2576ms
  t3 FAIL wait=2572ms org.springframework.transaction.CannotCreateTransactionException: Could not open JDBC Connection for transaction
  t4 ok wait=2575ms
  total=2578ms
```

`CannotCreateTransactionException` 是 Spring 包的壳，`getCause()` 才是 Hikari 的 `SQLTransientConnectionException`。**失败的是内层事务，外层事务已经提交了**——所以看到这个异常时，数据可能已经写进去一半。

更糟的形态是**池大小 < 嵌套层数 × 并发数**时出现循环等待：外层持连接等内层完成，内层等外层释放连接。实测这组因为 `connectionTimeout=2000` 兜底，等成超时而不是死锁；**把 `connectionTimeout` 调大就会变成真死锁**。

## 5. 泄漏检测：借了不还

`leakDetectionThreshold=2500ms`，借一个连接捏 3 秒再还：

```text
== S4 借连接不还（leakDetectionThreshold=2500ms）
  borrowed 1 connection, holding 3s…
11:52:41.016 [lab-pool:housekeeper] WARN com.zaxxer.hikari.pool.ProxyLeakTask -- Connection leak detection triggered for com.mysql.cj.jdbc.ConnectionImpl@16c5cb01 on thread lab.App.main(), stack trace follows
java.lang.Exception: Apparent connection leak detected
	at com.zaxxer.hikari.HikariDataSource.getConnection(HikariDataSource.java:99)
	at lab.App.leak(App.java:161)
	at lab.App.main(App.java:41)
	at java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)
	...
11:52:41.516 [lab.App.main()] INFO com.zaxxer.hikari.pool.ProxyLeakTask -- Previously reported leaked connection com.mysql.cj.jdbc.ConnectionImpl@16c5cb01 on thread lab.App.main() was returned to the pool (unleaked)
  closed
```

两件事值得记：

1. **`leakDetectionThreshold` 小于 2000ms 会被 Hikari 直接关掉**。启动日志会警告（实测原文）：
   ```text
   WARN com.zaxxer.hikari.HikariConfig -- lab-pool - leakDetectionThreshold is less than 2000ms or more than maxLifetime, disabling it.
   ```
   所以低于 2 秒的借用压根检测不到——**这个阈值不适合抓「正常但偏慢」的借用，只抓真的忘了 close**。
2. **归还后它会打一条「unleaked」**。生产上同时看到 `leak detection triggered` 和 `was returned ... (unleaked)`，说明代码路径没问题，只是慢；只有前者反复出现且没有对应的后者，才是真泄漏。

## 6. 常见坑

1. **`connectionTimeout` 只管借连接**。2000ms 拿不到就抛 `SQLTransientConnectionException`，与 SQL 执行超时（`socketTimeout`）无关。排查时先看异常消息里的 `total/active/idle/waiting` 四个数。
2. **裸连接用 try-with-resources，事务连接不能 close**。`DataSourceUtils.getConnection(ds)` 拿到的是事务绑定的连接，业务代码 close 掉，提交时直接 `JDBC commit failed: Connection is closed`（我第一版就踩了这个）。
3. **`REQUIRES_NEW` 是连接放大器**。一个线程两个连接，池大小要按「并发数 × 嵌套层数」估，不是按并发数。
4. **池满时报错的不是肇事者**。肇事事务照常提交，日志干净；受害者是一个无害的查询，异常信息里也看不出是谁占着池。要定位只能靠 `HikariPoolMXBean` 或连接池的 metrics。
5. **`leakDetectionThreshold` 有 2000ms 下限**，设小了被静默禁用，只留一行 WARN。
6. **`minimumIdle` 等于 `maximumPoolSize` 时没有收缩空间**。低峰期也占着 5 个 MySQL 连接，`maxLifetime` 到期才会逐个替换。
7. **`SQLTransientConnectionException` 是 transient**。按名字就该重试，但重试前必须确认上游事务没有部分提交——嵌套事务场景下外层可能已落库。

## 7. 重点总结

池耗尽的现象与原因经常是分离的：**报错的是第 N+1 个请求，占用池的是前 N 个事务，而两者可能毫无关系**。实测数字：

- `maximumPoolSize=5` + `connectionTimeout=2000ms`，20 个 `SLEEP(1)` 请求：前 10 个成功，后 10 个在 2021ms 整批失败。
- 5 个事务各做 3 秒外部 IO：5 个全部正常提交（3021–3036ms），第 6 个纯查询等 2016ms 后 `SQLTransientConnectionException`。
- `REQUIRES_NEW` 5 线程：3 成功 2 失败，失败的是**内层**事务，外层已提交。

三条可落地的判断规则：

1. 异常消息里出现 `Connection is not available, request timed out` → 池满，去查谁在长时间持有连接，重点看事务边界内的外部调用。
2. `CannotCreateTransactionException` 包着 `SQLTransientConnectionException` → 是**新开**事务失败，已提交的部分不会回滚，重试前先查数据。
3. `leakDetectionThreshold` 想抓真泄漏就设 5000ms 上下，别指望它抓「慢但正常」的借用。

## 8. 参考

- [HikariCP — Configuration (hikari-cp)](https://github.com/brettwooldridge/HikariCP#configuration-knobs-baby)
- [HikariCP — About Pool Sizing](https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing)
- [Spring — DataSourceUtils](https://docs.spring.io/spring-framework/docs/current/javadoc-api/org/springframework/jdbc/datasource/DataSourceUtils.html)
- [MySQL Connector/J — Connection Pooling](https://dev.mysql.com/doc/connector-j/en/connector-j-connp.html)
- 本机原始输出：`D:\dev-environment\odd-jobs\exp-2026-11-30\hikari\run-exhaust2.log`、`run-txio.log`、`run-rn.log`、`run-leak.log`
