"""Redis 持久化实测（持续写入版）。

三组实验：
  1. 写完即杀 —— 10 万条写完立刻 SIGKILL
  2. 边写边杀 —— 持续写入 3 秒后 SIGKILL，测 everysec 的 1 秒丢失窗口
  3. fsync 对吞吐的影响 —— redis-benchmark 测 ops/sec

跑法：python persist_test.py
"""
import socket, time, subprocess, threading, sys

DOCKER = 'docker'
PORT = 6382

def sh(cmd):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True)

def start_redis(rdb_opts='', aof=''):
    sh(f'{DOCKER} rm -f rp')
    r = sh(f'{DOCKER} run -d --name rp -p {PORT}:6379 redis:7-alpine {rdb_opts} {aof}'.strip())
    assert r.returncode == 0, r.stderr
    time.sleep(2)

def kill_and_restart():
    sh(f'{DOCKER} kill -s KILL rp')
    time.sleep(1)
    sh(f'{DOCKER} start rp')
    time.sleep(3)

def dbsize():
    r = sh(f'{DOCKER} exec rp redis-cli dbsize')
    return int(r.stdout.strip() or '0')


def write_batch(sock, buf, i, batch, stop_ev, counter):
    """发一批 SET，读全部 +OK，返回新 i"""
    cmds = []
    for _ in range(batch):
        k = f'k{i}'
        cmds.append(f'*3\r\n$3\r\nSET\r\n${len(k)}\r\n{k}\r\n$3\r\nxyz\r\n')
        i += 1
    sock.sendall(''.join(cmds).encode())
    for _ in range(batch):
        if stop_ev.is_set():
            break
        while b'\r\n' not in buf:
            try:
                chunk = sock.recv(4096)
            except socket.timeout:
                if stop_ev.is_set():
                    break
                continue
            if not chunk:
                return i, True
            buf += chunk
        idx = buf.find(b'\r\n')
        buf = buf[idx + 2:]
        counter[0] += 1
    return i, False


def write_loop(stop_ev, counter):
    """持续写入直到 stop_ev 被置位或连接断开，记录已收到 +OK 的条数"""
    sock = socket.create_connection(('127.0.0.1', PORT))
    sock.settimeout(0.5)
    buf = b''
    i = 0
    try:
        while not stop_ev.is_set():
            i, dead = write_batch(sock, buf, i, 1000, stop_ev, counter)
            if dead:
                break
    except (ConnectionError, OSError, socket.timeout):
        pass
    finally:
        sock.close()


def run_kill_during_write(label, fsync, duration=3.0, rounds=3):
    """持续写入 duration 秒后杀容器，比较已 ack 数与重启后 dbsize"""
    results = []
    for _ in range(rounds):
        aof = f'--appendonly yes --appendfsync {fsync}' if fsync else ''
        start_redis(aof=aof)
        stop_ev = threading.Event()
        counter = [0]
        t = threading.Thread(target=write_loop, args=(stop_ev, counter), daemon=True)
        t.start()
        time.sleep(duration)
        kill_and_restart()
        stop_ev.set()
        t.join(timeout=3)
        after = dbsize()
        done = counter[0]
        lost = max(0, done - after)
        pct = 100.0 * lost / max(1, done)
        results.append((done, after, lost, pct))
        sh(f'{DOCKER} rm -f rp')
    # 取中位数
    losts = sorted(r[2] for r in results)
    median = losts[len(losts) // 2]
    print(f'  {label:14s} 每轮: ' + '  '.join(f'ack{r[0]}→{r[1]}丢{r[2]}' for r in results)
          + f'   中位丢失 {median}')


def run_write_then_kill(label, rdb_opts='', aof='', n=100000):
    """一次性写 n 条，全部写完后立即杀"""
    start_redis(rdb_opts, aof)
    parts = []
    for i in range(n):
        k = f'key:{i}'
        v = 'x' * 100
        parts.append(f'*3\r\n$3\r\nSET\r\n${len(k)}\r\n{k}\r\n${len(v)}\r\n{v}\r\n')
    data = ''.join(parts).encode()
    subprocess.run(['docker', 'exec', '-i', 'rp', 'redis-cli', '--pipe'],
                   input=data, capture_output=True)
    before = dbsize()
    kill_and_restart()
    after = dbsize()
    lost = max(0, before - after)
    pct = 100.0 * lost / max(1, before)
    print(f'  {label:22s} 杀前 {before:7d} -> 重启 {after:7d}  丢失 {lost:6d}  ({pct:.1f}%)')
    sh(f'{DOCKER} rm -f rp')


def run_benchmark(label, fsync):
    """测不同 fsync 的写入吞吐"""
    aof = f'--appendonly yes --appendfsync {fsync}' if fsync else ''
    start_redis(aof=aof)
    r = sh(f'{DOCKER} exec rp redis-benchmark -p 6379 -n 1000000 -c 50 -t set -q')
    ops = r.stdout.strip() or '?'
    print(f'  {label:22s} {ops} ops/sec')
    sh(f'{DOCKER} rm -f rp')


if __name__ == '__main__':
    print('=== 实验 1：写 10 万条，写完立即 SIGKILL\n')
    run_write_then_kill('无持久化（默认）')
    run_write_then_kill('RDB save 900 1', rdb_opts='--save 900 1')
    run_write_then_kill('AOF everysec', aof='--appendonly yes --appendfsync everysec')
    run_write_then_kill('AOF always', aof='--appendonly yes --appendfsync always')
    run_write_then_kill('AOF no', aof='--appendonly yes --appendfsync no')

    print('\n=== 实验 2：持续写入 3 秒后 SIGKILL（测 everysec 的 1 秒窗口）\n')
    run_kill_during_write('AOF everysec', 'everysec')
    run_kill_during_write('AOF always', 'always')
    run_kill_during_write('AOF no', 'no')

    print('\n=== 实验 3：fsync 对写入吞吐的影响（100 万条，50 并发）\n')
    run_benchmark('无持久化', None)
    run_benchmark('AOF everysec', 'everysec')
    run_benchmark('AOF always', 'always')
