# share-link-design-lab

「分享链接接口设计」的可复现实验代码。
配套文章：[分享链接接口设计](/2026/12/share-link-design/)。

四组实验，分别对应文章的四节：token 碰撞/枚举面、访问次数上限、幂等、密码哈希成本。

## 依赖

```bash
pip install redis mysql-connector-python bcrypt
```

```bash
# MySQL 8.4，端口映射到 3308
docker run -d --name share-mysql \
  -e MYSQL_ROOT_PASSWORD=lab -e MYSQL_DATABASE=share_lab \
  -p 3308:3306 mysql:8.4 --default-time-zone=+00:00

# Redis 8，端口映射到 6380
docker run -d --name share-redis -p 6380:6379 redis:8.12.2
```

## 运行

```bash
python3 lab.py token     # 4/8/12 位 token 的碰撞，以及枚举命中时间
python3 lab.py cap       # 100 并发打 50 次上限，三种写法对比
python3 lab.py idem      # 50 并发同 requestId，Redis/DB 唯一索引对比
python3 lab.py bcrypt    # bcrypt cost 10/12 的验证耗时与 4 位密码穷举时间
python3 lab.py all
```

## 每个模式量什么

| 模式 | 文章章节 | 量什么 |
| --- | --- | --- |
| `token` | 3.2 | 4 位样本验证生日公式；8/12 位在 500 万样本下的碰撞；1000 万有效链接下随机枚举的首次命中时间 |
| `cap` | 3.3 | 条件 UPDATE、先查再写、无条件自增三者在 100 并发 / 上限 50 下的放行次数与最终计数 |
| `idem` | 3.4 | Redis SETNX 50 并发赢家数；无唯一索引/有唯一索引的表行数；Redis key 丢失后的重放结果 |
| `bcrypt` | 3.5 | cost 10/12 的 verify 中位数；4 位字母数字的离线穷举时间与限流后的时间 |

## 测量前提

1. WSL2 Ubuntu，16 逻辑核，内存 7.4 GiB；MySQL 8.4.13（Docker），Redis 8.12.2（Docker），Python 3.12，bcrypt 5.1.0。
2. token 部分用拒绝采样保证均匀；碰撞数按「重复出现的次数」统计，不是「有碰撞的 token 种数」。
3. `cap` 的 `check` 模式用 `threading.Barrier` 让 100 个线程先读到同一个旧值，把「读-判-写」的窗口拉开到可稳定观测；生产中的窗口更窄，但竞态相同。
4. `bcrypt` 的耗时包含 Python 调用开销；绝对数字换机器会变，比值和量级可用。
5. MySQL 的最大连接数为默认 151，实验中最多 100 个并发连接。

## 原始输出

`logs/run.txt` 是 `python3 lab.py all` 的完整输出；分项输出在 `logs/*.txt`。
