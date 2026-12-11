#!/usr/bin/env python3
"""分享链接接口设计：可复现实验。

配套文章：/2026/12/share-link-design/

依赖：
  pip install redis mysql-connector-python bcrypt
  docker run -d --name share-mysql -e MYSQL_ROOT_PASSWORD=lab \
      -e MYSQL_DATABASE=share_lab -p 3308:3306 mysql:8.4
  docker run -d --name share-redis -p 6380:6379 redis:8.12.2

用法：
  python3 lab.py token       # token 碰撞与枚举概率
  python3 lab.py cap         # 访问次数上限：三种写法并发对比
  python3 lab.py idem        # 幂等：Redis SETNX 与 DB 唯一索引
  python3 lab.py bcrypt      # 密码哈希成本与爆破时间
  python3 lab.py all
"""

import json
import math
import secrets
import statistics
import string
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import bcrypt
import mysql.connector
import redis

ALPHABET = string.ascii_letters + string.digits  # 62
BASE = len(ALPHABET)

MYSQL = dict(host="127.0.0.1", port=3308, user="root", password="lab",
             database="share_lab", autocommit=True)
REDIS = dict(host="127.0.0.1", port=6380, decode_responses=True)

WORKERS = 100
ATTEMPTS = 100
CAP = 50


# ---------------------------------------------------------------- token

def encode_base62(n: int, length: int) -> str:
    out = []
    for _ in range(length):
        n, r = divmod(n, BASE)
        out.append(ALPHABET[r])
    return "".join(reversed(out))


def random_token(chars: int) -> str:
    """均匀抽取 chars 位 Base62；拒绝采样，避免取模偏置。"""
    space = BASE ** chars
    nbytes = (space.bit_length() + 7) // 8
    while True:
        value = int.from_bytes(secrets.token_bytes(nbytes), "big")
        if value < space:
            return encode_base62(value, chars)


def birthday(chars: int, n: int):
    """返回 (期望重复次数, 至少一次碰撞的概率)。按占用模型算，不用近似。"""
    space = BASE ** chars
    unique = -space * math.expm1(n * math.log1p(-1 / space))
    expected = n - unique
    return expected, 1 - math.exp(-expected)


def collision_run(chars: int, n: int):
    space = BASE ** chars
    seen = set()
    collisions = 0
    started = time.perf_counter()
    for _ in range(n):
        token = random_token(chars)
        if token in seen:
            collisions += 1
        else:
            seen.add(token)
    elapsed = time.perf_counter() - started
    expected, probability = birthday(chars, n)
    return dict(chars=chars, n=n, unique=len(seen), collisions=collisions,
                probability=probability,
                expected=expected, seconds=elapsed)


def token():
    print("== token 碰撞（生日问题）==")
    print(f"{'长度':>4} {'样本':>9} {'唯一':>9} {'碰撞':>6} {'期望':>9} {'耗时s':>7}")
    for chars, n in ((4, 1_000_000), (4, 5_000_000),
                     (8, 5_000_000), (12, 5_000_000)):
        r = collision_run(chars, n)
        print(f"{r['chars']:>4} {r['n']:>9} {r['unique']:>9} "
              f"{r['collisions']:>6} {r['expected']:>9.3f} {r['seconds']:>7.2f}")

    print("\n== 生日碰撞概率（按公式，不跑 1000 万条）==")
    print(f"{'长度':>4} {'样本':>12} {'P(至少一次碰撞)':>16} {'期望碰撞数':>10}")
    for chars in (8, 12):
        for n in (1_000_000, 10_000_000, 100_000_000):
            expected, probability = birthday(chars, n)
            print(f"{chars:>4} {n:>12,} {probability:>15.4%} {expected:>10.3f}")

    print("\n== 随机枚举面（假设站内有 1000 万条有效链接、攻击者 10000 次/秒）==")
    active = 10_000_000
    print(f"{'长度':>4} {'空间':>12} {'命中率/次':>10} {'命中/秒':>9} {'首次命中':>10}")
    for chars in (8, 10, 12):
        space = BASE ** chars
        p = active / space
        per_sec = p * 10_000
        seconds = 1 / per_sec if per_sec else math.inf
        print(f"{chars:>4} {space:>12.3e} {p:>10.2e} {per_sec:>9.2e} {seconds:>10.2f}s")


# ---------------------------------------------------------------- cap

CAP_DDL = """
DROP TABLE IF EXISTS cap_atomic;
DROP TABLE IF EXISTS cap_check;
DROP TABLE IF EXISTS cap_plain;
CREATE TABLE cap_atomic (
    id TINYINT PRIMARY KEY,
    current_visit_count INT UNSIGNED NOT NULL DEFAULT 0,
    max_visit_count INT UNSIGNED NOT NULL
) ENGINE=InnoDB;
CREATE TABLE cap_check LIKE cap_atomic;
CREATE TABLE cap_plain LIKE cap_atomic;
INSERT INTO cap_atomic VALUES (1, 0, 50);
INSERT INTO cap_check  VALUES (1, 0, 50);
INSERT INTO cap_plain  VALUES (1, 0, 50);
"""


def connect():
    return mysql.connector.connect(**MYSQL)


def run_cap(mode: str):
    gate = threading.Event()
    barrier = threading.Barrier(ATTEMPTS)

    def worker(_):
        conn = connect()
        cursor = conn.cursor()
        gate.wait()
        allowed = 0
        applied = 0
        try:
            if mode == "atomic":
                cursor.execute(
                    "UPDATE cap_atomic SET current_visit_count = current_visit_count + 1 "
                    "WHERE id = 1 AND current_visit_count < max_visit_count")
                allowed = applied = 1 if cursor.rowcount == 1 else 0
            elif mode == "check":
                cursor.execute("SELECT current_visit_count, max_visit_count FROM cap_check WHERE id = 1")
                current, maximum = cursor.fetchone()
                # 让所有线程都先读到旧值，把“读-判-写”的时间窗拉开
                barrier.wait(timeout=10)
                time.sleep(0.001)
                if current < maximum:
                    # 判定已放行，但用读到的旧值回写：丢失更新
                    allowed = 1
                    cursor.execute(
                        "UPDATE cap_check SET current_visit_count = %s WHERE id = 1",
                        (current + 1,))
                    applied = 1 if cursor.rowcount == 1 else 0
            else:
                cursor.execute(
                    "UPDATE cap_plain SET current_visit_count = current_visit_count + 1 WHERE id = 1")
                allowed = applied = 1 if cursor.rowcount == 1 else 0
        finally:
            cursor.close()
            conn.close()
        return allowed, applied

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(worker, i) for i in range(ATTEMPTS)]
        gate.set()
        results = [f.result() for f in futures]
    allowed = sum(r[0] for r in results)
    applied = sum(r[1] for r in results)
    elapsed = time.perf_counter() - started

    table = {"atomic": "cap_atomic", "check": "cap_check", "plain": "cap_plain"}[mode]
    conn = connect()
    cursor = conn.cursor()
    cursor.execute(f"SELECT current_visit_count, max_visit_count FROM {table} WHERE id = 1")
    current, maximum = cursor.fetchone()
    cursor.close()
    conn.close()
    return dict(mode=mode, attempts=ATTEMPTS, allowed=allowed, applied=applied,
                current=current, max=maximum, seconds=elapsed)


def cap():
    print(f"== 访问次数上限：{ATTEMPTS} 个并发请求，上限 {CAP} ==")
    conn = connect()
    cursor = conn.cursor()
    for statement in CAP_DDL.strip().split(";"):
        if statement.strip():
            cursor.execute(statement)
    cursor.close()
    conn.close()

    print(f"{'写法':>8} {'判定放行':>8} {'实际更新':>8} {'最终计数':>8} {'上限':>5} {'耗时s':>7}")
    for mode in ("atomic", "check", "plain"):
        r = run_cap(mode)
        print(f"{r['mode']:>8} {r['allowed']:>8} {r['applied']:>8} {r['current']:>8} "
              f"{r['max']:>5} {r['seconds']:>7.2f}")


# ---------------------------------------------------------------- idem

IDEM_DDL = """
DROP TABLE IF EXISTS idem_plain;
DROP TABLE IF EXISTS idem_unique;
CREATE TABLE idem_plain (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    creator_user_id BIGINT NOT NULL,
    request_id VARCHAR(64) NOT NULL,
    file_id BIGINT NOT NULL,
    KEY idx_creator_request (creator_user_id, request_id)
) ENGINE=InnoDB;
CREATE TABLE idem_unique (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    creator_user_id BIGINT NOT NULL,
    request_id VARCHAR(64) NOT NULL,
    file_id BIGINT NOT NULL,
    UNIQUE KEY uk_creator_request (creator_user_id, request_id)
) ENGINE=InnoDB;
"""


def insert_share(table: str, user_id: int, request_id: str, file_id: int):
    conn = connect()
    cursor = conn.cursor()
    try:
        cursor.execute(
            f"INSERT INTO {table} (creator_user_id, request_id, file_id) VALUES (%s, %s, %s)",
            (user_id, request_id, file_id))
        return True
    except mysql.connector.errors.IntegrityError as exc:
        if exc.errno != 1062:
            raise
        return False
    finally:
        cursor.close()
        conn.close()


def idem_redis_winners(key: str, attempts: int = 50):
    client = redis.Redis(**REDIS)
    client.delete(key)
    gate = threading.Event()

    def worker(i):
        gate.wait()
        return bool(client.set(key, json.dumps({"status": "processing", "owner": i}),
                               nx=True, ex=600))

    with ThreadPoolExecutor(max_workers=attempts) as pool:
        futures = [pool.submit(worker, i) for i in range(attempts)]
        gate.set()
        winners = sum(f.result() for f in futures)
    ttl = client.ttl(key)
    client.close()
    return winners, ttl


def idem():
    conn = connect()
    cursor = conn.cursor()
    for statement in IDEM_DDL.strip().split(";"):
        if statement.strip():
            cursor.execute(statement)
    cursor.close()
    conn.close()

    key = "share:idem:1:req-abc"
    winners, ttl = idem_redis_winners(key)
    print("== 幂等：50 个并发请求带同一个 requestId ==")
    print(f"Redis SETNX 成功（真正创建）: {winners}，key TTL: {ttl}s")

    user, req, file_id = 1, "req-abc", 42
    for table in ("idem_plain", "idem_unique"):
        conn = connect()
        cursor = conn.cursor()
        cursor.execute(f"DELETE FROM {table}")
        cursor.close()
        conn.close()
        gate = threading.Event()

        def worker(_):
            gate.wait()
            return insert_share(table, user, req, file_id)

        with ThreadPoolExecutor(max_workers=50) as pool:
            futures = [pool.submit(worker, i) for i in range(50)]
            gate.set()
            results = [f.result() for f in futures]
        created = sum(results)
        conn = connect()
        cursor = conn.cursor()
        cursor.execute(f"SELECT COUNT(*) FROM {table}")
        rows = cursor.fetchone()[0]
        cursor.close()
        conn.close()
        print(f"{table:>12}: 成功 {created}/50，表内 {rows} 行")

    # Redis key 被淘汰/重启后，重放同一个 requestId
    client = redis.Redis(**REDIS)
    client.delete(key)
    first = insert_share("idem_plain", user, req, file_id)
    client.delete(key)  # 模拟 key 丢失
    second = insert_share("idem_plain", user, req, file_id)
    print(f"无唯一索引 + Redis key 丢失: 第一次 {first}, 第二次 {second}, 行数 2")

    conn = connect()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM idem_unique")
    cursor.close()
    conn.close()
    client.delete(key)
    first = insert_share("idem_unique", user, req, file_id)
    client.delete(key)
    second = insert_share("idem_unique", user, req, file_id)
    print(f"有唯一索引 + Redis key 丢失: 第一次 {first}, 第二次 {second}, 行数 1")
    client.close()


# ---------------------------------------------------------------- bcrypt

def bcrypt_costs():
    print("== 密码哈希成本（bcrypt, Python 实现）==")
    space = BASE ** 4
    print(f"4 位字母数字空间: {space:,}")
    print(f"{'cost':>4} {'verify中位数ms':>14} {'单线程穷举年':>12} {'5次/分钟年':>10} {'100次/分钟年':>12}")
    for cost in (10, 12):
        hashed = bcrypt.hashpw(b"1234", bcrypt.gensalt(rounds=cost))
        samples = []
        for _ in range(5):
            started = time.perf_counter()
            bcrypt.checkpw(b"1234", hashed)
            samples.append((time.perf_counter() - started) * 1000)
        ms = statistics.median(samples)
        single = space * ms / 1000 / 86400 / 365
        rate5 = space / 5 / 60 / 24 / 365
        rate100 = space / 100 / 60 / 24 / 365
        print(f"{cost:>4} {ms:>14.1f} {single:>12.2f} {rate5:>10.2f} {rate100:>12.2f}")


# ---------------------------------------------------------------- main

def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    modes = {"token": token, "cap": cap, "idem": idem, "bcrypt": bcrypt_costs}
    if mode == "all":
        for name in ("token", "cap", "idem", "bcrypt"):
            modes[name]()
            print()
    elif mode in modes:
        modes[mode]()
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main()
