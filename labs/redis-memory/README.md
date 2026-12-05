# redis-memory-lab

「Redis 内存打满会怎样：maxmemory、八种淘汰策略与那个静默失效的坑」的可复现实验代码。
配套文章：[Redis 内存打满会怎样](/2026/12/redis-memory/)。

用 `StringRedisTemplate`（Spring Data Redis + Lettuce），不直接碰 Jedis。

## 快速开始

```bash
docker run -d --name redis-lab -p 6380:6379 redis:7-alpine
```

## 编译与运行

```bash
mvn dependency:build-classpath -Dmdep.outputFile=cp.txt
javac -encoding UTF-8 -cp "$(cat cp.txt)" -d out src/lab/*.java

java -cp "out;$(cat cp.txt)" lab.Evict limit       # maxmemory 0：不设上限
java -cp "out;$(cat cp.txt)" lab.Evict noeviction  # 默认策略：满了拒绝写
java -cp "out;$(cat cp.txt)" lab.Evict policies    # 八种策略各自淘汰谁（约 20 分钟）
java -cp "out;$(cat cp.txt)" lab.Evict hotcold     # allkeys vs volatile 分水岭
java -cp "out;$(cat cp.txt)" lab.VCheck2           # volatile-* 为什么淘汰失败
```

Linux/macOS 上把 classpath 分隔符 `;` 换成 `:`。

## 两个必须知道的测量前提

1. **`evicted_keys` 是自启动以来的累计值**。换策略前必须 `resetConfigStats`，否则每一行都继承上一行的数，对比表全是错的。代码里 `reset()` 已经做了这件事。
2. **不要并行跑多个实验**。多个进程同时读写同一个 Redis 实例，淘汰数会互相污染，结果完全不可复现（我踩过：同一条命令三次跑出 0 / 174633 / 274164 三个数）。

## 原始输出

`logs/` 下是文章引用的原始输出：

- `policies.log` —— 八种策略对比表
- `hotcold.log` —— allkeys vs volatile 两种场景
- `summary.txt` —— 全部结论汇总
