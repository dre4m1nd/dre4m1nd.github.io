---
title: "MySQL 索引失效实测：30 万行跑完，六条口诀里三条要改"
slug: mysql-index-invalidation
date: 2026-11-29 10:41:26
description: "30 万行的表上逐条跑 EXPLAIN ANALYZE：违背最左前缀确实全扫（82ms），函数包裹列 97ms vs 改写范围 0.48ms，varchar 列传数字 100ms vs 传字符串 0.02ms；但也有三条口诀不成立——跳过中间列 MySQL 8 会用 skip scan（0.099ms），范围条件不会断掉后面的列，低区分度索引优化器照走不误（324ms），比强制全表扫（172ms）还慢一倍。"
categories:
  - 技术
tags:
  - MySQL 索引
cover: /img/2026/11/mysql-index-invalidation.jpg
---

> 「违背最左前缀就失效」「函数包住列就失效」「区分度低就别建索引」——这些口诀在 MySQL 5.7 上大多成立，到了 8.x 有些已经不成立了。照口诀优化，容易把能用的索引删掉，或者盯着一句已经过时的解释去改代码。
>
> 这篇在一张 30 万行的表上，把十种常见写法逐条跑 `EXPLAIN ANALYZE`，只看两个数：**实际耗时**和**实际扫了多少行**。结论有对有错：四条确实失效，三条要改，一条是优化器自己选错了。和 [MySQL 四档隔离级别那篇](/2026/11/mysql-isolation-levels/)是同一台实例上的上下两篇——那篇讲锁和快照，这篇讲优化器怎么选索引。
>
> 环境：MySQL 8.4.7（官方 zip 版，端口 3307），Windows，表 `idx_demo` 30 万行，`idx_abc(a,b,c)`、`idx_name(name)`、`idx_created(created_at)`、`idx_status(status)`。所有数字都是 `EXPLAIN ANALYZE` 里读出来的实际值，不是估算。

## 1. 结论先行

| 写法 | 执行计划 | 实际耗时 | 扫描行数 |
| --- | --- | --- | --- |
| `a=? AND b=? AND c=?` | `ref` + `Using index` | 0.061 ms | 300 |
| 只给 `b=?`（违背最左前缀） | `index` 全索引扫 | **82 ms** | 300,000 |
| 给 `a=? AND c=?`（跳过中间列） | `range` + skip scan | 0.099 ms | 300 |
| `DATE(created_at)=?` | `index` 扫全部 | **97 ms** | 300,000 |
| 改写成 `created_at >= ? AND < ?` | `range` | 0.484 ms | 1,000 |
| `name = 12345`（列是 varchar） | `index` 扫全部 | **100 ms** | 300,000 |
| `name = '12345'` | `ref` | 0.020 ms | 6 |
| `LIKE '%123%'` | `index` 扫全部 | **97 ms** | 300,000 |
| `LIKE '123%'` | `range` | 0.278 ms | 666 |
| `a=? OR amount>?`（一侧无索引） | `ALL` 全表扫 | 128 ms | 300,000 |
| `a BETWEEN 7 AND 9 AND b=1` | `range`（b 仍是边界） | 1.31 ms | 3,000 |
| `ORDER BY b,c` | 索引序，无排序 | 0.075 ms | 10 |
| `ORDER BY c` | `Using filesort` | 0.621 ms | 10 |
| `status=?` 只取 id（覆盖） | `ref` + `Using index` | 37.6 ms | 150,000 |
| `status=?` 取全部列 | `ref` + 回表 | **324 ms** | 150,000 |
| 同上但 `IGNORE INDEX` | `ALL` 全表扫 | 172 ms | 300,000 |
| 只取 `a,b,c` | 覆盖索引 | 0.582 ms | 3,000 |
| `SELECT *` 同条件 | 回表 | 10.3 ms | 3,000 |

三句话：

1. **索引失效的本质不是「写法不对」，是「无法在索引上定位」。** 列被函数包住、被隐式转换、前缀不确定，都让 B+ 树无从比较，只能扫。
2. **MySQL 8 比口诀聪明。** 跳过中间列有 skip scan；范围条件后面的等值列仍会进 `range` 边界。
3. **优化器也会选错。** 一半行命中时它仍走索引回表，324ms，比强制全表扫的 172ms 慢近一倍。

## 2. 实验怎么搭的

```sql
CREATE TABLE idx_demo (
  id INT PRIMARY KEY AUTO_INCREMENT,
  a INT NOT NULL, b INT NOT NULL, c INT NOT NULL,
  name VARCHAR(32) NOT NULL,
  created_at DATETIME NOT NULL,
  status TINYINT NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  KEY idx_abc (a,b,c),
  KEY idx_name (name),
  KEY idx_created (created_at),
  KEY idx_status (status)
) ENGINE=InnoDB;
```

用递归 CTE 灌 30 万行，`a`、`b`、`c` 用不同的乘数取模，保证任意组合都能命中；`name` 存纯数字字符串（用于测隐式转换），`created_at` 分布在 300 天里，`status` 只有 0/1。建表到 `ANALYZE TABLE` 完成约 **9.4 秒**。

读执行计划只看三处：`actual time=开始..结束`（这条算子的实际耗时）、`rows=`（**实际**行数，不是估算）、`loops=`（重复次数）。普通 `EXPLAIN` 的 `rows` 是估算，和实际能差一个数量级。

## 3. 确实会失效的四条

### 3.1. 违背最左前缀：扫全索引

```sql
SELECT id FROM idx_demo WHERE b=1
```

```text
-> Filter: (idx_demo.b = 1)  (actual time=4.3..79.9 rows=30000 loops=1)
    -> Covering index scan on idx_demo using idx_abc  (actual time=0.767..64.1 rows=300000 loops=1)
```

`type=index`：把整个索引扫一遍，300,000 行进过滤，最后剩 30,000 行。**82ms。** 有索引，但等于没有。

### 3.2. 函数包住列：索引直接不可用

```sql
SELECT id FROM idx_demo WHERE DATE(created_at)='2026-05-01'
```

```text
-> Filter: (cast(idx_demo.created_at as date) = '2026-05-01')  (actual time=46..106 rows=1000 loops=1)
    -> Covering index scan on idx_demo using idx_created  (actual time=0.192..78 rows=300000 loops=1)
```

B+ 树按 `created_at` 原值排序，`cast(... as date)` 之后每一行都要重算，无法二分。改写成范围：

```sql
WHERE created_at >= '2026-05-01' AND created_at < '2026-05-02'
```

```text
-> Covering index range scan on idx_demo using idx_created
   over ('2026-05-01 00:00:00' <= created_at < '2026-05-02 00:00:00')  (actual time=0.0306..0.313 rows=1000 loops=1)
```

**97.1ms → 0.484ms，200 倍。**

### 3.3. 隐式类型转换：varchar 列传数字

```sql
SELECT id FROM idx_demo WHERE name = 12345      -- 列是 varchar
```

```text
-> Filter: (idx_demo.`name` = 12345)  (actual time=5.43..101 rows=6 loops=1)
    -> Covering index scan on idx_demo using idx_name  (actual time=0.127..74.8 rows=300000 loops=1)
```

MySQL 比较 `varchar` 与数字时，把**列**转成 double 再比，索引照样不可用。同一个条件传字符串：

```text
-> Covering index lookup on idx_demo using idx_name (name='12345')  (actual time=0.0186..0.0226 rows=6 loops=1)
```

**100ms → 0.020ms，5000 倍。** 这个坑在 Java 里最常见：`WHERE user_id = #{id}`，而 `user_id` 是 `varchar`，MyBatis 传了个 `Long`。

### 3.4. 前导通配：LIKE '%x'

```sql
WHERE name LIKE '%123%'   -- index scan，97.3ms，扫 300,000 行
WHERE name LIKE '123%'    -- range，0.278ms，扫 666 行
```

前缀确定才能二分，`%` 开头只能从头扫。需要中缀搜索就上全文索引或倒排，别在 B+ 树上抠。

### 3.5. 顺带：OR 一侧无索引

```sql
SELECT id FROM idx_demo WHERE a=7 OR amount > 900
```

```text
-> Table scan on idx_demo  (actual time=0.184..92.5 rows=300000 loops=1)
```

`type=ALL`，128ms。`amount` 上没有索引，优化器没法做 index merge，只能全表扫——**OR 里只要有一侧没索引，整个条件就退化成全表扫。**

## 4. 需要改口的三条

### 4.1. 「跳过中间列就失效」——MySQL 8 有 skip scan

```sql
SELECT id FROM idx_demo WHERE a=7 AND c=313   -- 索引是 (a,b,c)
```

```text
-> Covering index skip scan on idx_demo using idx_abc over a = 7, c = 313
   (actual time=0.0868..0.213 rows=300 loops=1)
```

`Extra` 里明确写着 `Using index for skip scan`。执行计划把 `a=7` 的每个取值下的 `b` 都当作独立区间去跳，所以只用 `a`、`c` 也能走索引。**0.099ms，比等值慢不到一倍。**

这是 MySQL 8.0.13 引入的能力，5.7 上没有。老文章里的例子拿到 8.x 复现不出来，很正常。

### 4.2. 「范围条件会断掉后面的列」——这里没有断

```sql
WHERE a BETWEEN 7 AND 9 AND b=1      -- 索引 (a,b,c)
```

```text
-> Covering index range scan on idx_demo using idx_abc
   over (7 <= a <= 9 AND b = 1)  (actual time=0.217..1.45 rows=6000 loops=1)
```

`b=1` 仍然进了范围边界，扫描 6,000 行、过滤后 3,000 行，1.31ms。对比等值写法 `a=7 AND b=1` 的 0.774ms——**只差 1.7 倍，不是「退化成只用 a」。**

准确的说法是：范围列之后的**索引列仍可作为每个范围值的边界**，真正断掉的是「范围之后还想靠索引排序」。

### 4.3. 「区分度低就别建索引」——优化器不这么想

```sql
SELECT * FROM idx_demo WHERE status=1    -- 一半的行
```

```text
-> Index lookup on idx_demo using idx_status (status=1)  (actual time=1.26..343 rows=150000 loops=1)
```

**324ms。** 同样的查询强制全表扫：

```sql
SELECT * FROM idx_demo IGNORE INDEX (idx_status) WHERE status=1
```

```text
-> Table scan on idx_demo  (actual time=0.308..172 rows=150000 loops=1)
```

**172ms，快 1.9 倍。** 优化器高估了顺序读的收益、低估了 15 万次回表的随机 I/O，于是选了更慢的计划。

这条对生产的意义：**不要只看「有没有走索引」，要看 `EXPLAIN ANALYZE` 的实际耗时。** 走索引也可能是最差的那条路。

## 5. 排序：索引序与 filesort

```sql
WHERE a=7 ORDER BY b, c   -- 0.075ms，索引天然有序，取 10 行就停
WHERE a=7 ORDER BY c      -- 0.621ms，Using filesort，先把 3000 行捞出来再排
```

`(a,b,c)` 的排列是「先 a 后 b 后 c」，`WHERE a=7` 等值之后，剩下的顺序正好是 `b,c`。换成 `ORDER BY c`，索引序用不上，只能排序。数据量小的时候只差 8 倍，但在 `LIMIT 10` 的翻页查询里，这意味着「读 10 行」和「读 3000 行再排序」的区别。

## 6. 覆盖索引：同样的条件差 18 倍

```text
SELECT a,b,c WHERE a=7 AND b=1  -> Covering index lookup, 0.582ms
SELECT *     WHERE a=7 AND b=1  -> Index lookup + 回表, 10.3ms
```

前者只读索引页；后者每一行都要按主键回表取 `name/created_at/status/amount`。3,000 行就是 3,000 次随机读。

## 7. 排查顺序（按投入产出比）

1. **先看 `EXPLAIN ANALYZE` 的 `actual time` 和 `rows`**，不要只看 `type`。有没有走索引和快不快是两件事。
2. **看 `filtered` / `rows` 的比例**：扫描 30 万返回 6 行，就是索引没参与定位。
3. **查写法**：列上有没有函数、类型对不对得上、`LIKE` 有没有前导 `%`、`OR` 两侧是不是都有索引。
4. **最后才考虑加索引**：先确认现有索引为何没用上，再加一个只会多一份写入成本。

## 8. 常见坑

- **`EXPLAIN` 的 `rows` 是估算。** 改成 `EXPLAIN ANALYZE` 才看得到实际行数与耗时。
- **隐式转换是最隐蔽的一条。** 代码里看不出来，`EXPLAIN` 里也只显示 `Using where`，只有对比 `type` 从 `ref` 变成 `index` 才发现。
- **`OR` 里的任意一侧没索引，整个条件全表扫。**
- **走索引不等于快**：本例 324ms（索引回表）vs 172ms（全表扫），差一倍。
- **`ORDER BY` 能不能用索引，看等值列之后剩下的顺序**，不是看有没有索引。
- **`SELECT *` 会杀死覆盖索引**，需要哪几列就写哪几列。

## 9. 重点总结

- **30 万行实测：违背最左前缀 82ms、函数包裹 97ms、隐式转换 100ms、前导通配 97ms**，四条口诀仍然成立。
- **三条要改**：跳过中间列有 skip scan（0.099ms）、范围条件不会断掉后续等值列（1.31ms）、低区分度索引优化器照走（324ms，比全表扫慢 1.9 倍）。
- **改写比加索引便宜**：函数条件改成范围，97ms → 0.48ms；隐式转换补上引号，100ms → 0.02ms。
- **覆盖索引带来 18 倍差距**（0.58ms vs 10.3ms），`SELECT *` 是最常见的破坏方式。
- **判断依据只有一个**：`EXPLAIN ANALYZE` 的 `actual time` 与 `rows`，不是「有没有走索引」。

## 10. 参考

- [MySQL 8.4 Reference Manual — EXPLAIN ANALYZE](https://dev.mysql.com/doc/refman/8.4/en/explain.html#explain-analyze)
- [MySQL 8.4 Reference Manual — Range Optimization](https://dev.mysql.com/doc/refman/8.4/en/range-optimization.html)
- [MySQL 8.4 Reference Manual — Index Skip Scan](https://dev.mysql.com/doc/refman/8.4/en/range-optimization.html#range-access-skip-scan)
