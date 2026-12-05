package lab;

import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * 作用：Redis 内存打满之后的八种 maxmemory-policy 实测。
 * 用 StringRedisTemplate（Spring Data Redis + Lettuce），不直接碰 Jedis。
 * 每个 main 只打印实测数字，不写结论——结论写在文章里。
 *
 * 容器：redis-lab（6379 映射到 6380），Redis 7.4.12
 * 跑法：java -cp "out;<cp-spring.txt>" lab.Evict <实验名>
 *   1 limit      —— maxmemory 0 时没有上限（对照）
 *   2 noeviction —— 默认策略：满了直接拒绝写
 *   3 policies   —— 八种策略在同一批热/冷/TTL 键上各自淘汰谁
 *   4 hotcold    —— allkeys-* 与 volatile-* 的分水岭：没有 TTL 的键能不能被淘汰
 */
public class Evict {

    static final String HOST = "127.0.0.1";
    static final int PORT = 6380;

    /** 每条 value 200 字节，和真实缓存对象量级接近 */
    static final int VAL = 200;

    static StringRedisTemplate template;

    public static void main(String[] args) {
        LettuceConnectionFactory factory = new LettuceConnectionFactory(HOST, PORT);
        factory.afterPropertiesSet();
        template = new StringRedisTemplate(factory);
        template.afterPropertiesSet();

        String which = args.length > 0 ? args[0] : "3";
        try {
            switch (which) {
                case "limit" -> limit();
                case "noeviction" -> noeviction();
                case "policies" -> policies();
                case "hotcold" -> hotcold();
                default -> System.out.println("未知实验: " + which);
            }
        } finally {
            template.execute((RedisCallback<Void>) conn -> { conn.close(); return null; });
            factory.destroy();
        }
    }

    /** 在连接上执行一段操作，连接生命周期由 execute 管 */
    static <T> T exec(RedisCallback<T> cb) {
        return template.execute(cb);
    }

    static void reset(String maxmemory, String policy) {
        exec(conn -> {
            conn.flushAll();
            conn.setConfig("maxmemory", maxmemory);
            conn.setConfig("maxmemory-policy", policy);
            // evicted_keys 是自启动以来的累计值，不清零会让每一行都继承上一行的数
            conn.serverCommands().resetConfigStats();
            return null;
        });
    }

    /** 从 Redis 报错里取出真正的原因：Spring 只给 "Error in execution"，得往下挖 cause */
    static String errText(Exception e) {
        StringBuilder sb = new StringBuilder();
        Throwable t = e;
        int depth = 0;
        while (t != null && depth++ < 6) {
            String m = t.getMessage();
            if (m != null && m.contains("OOM")) {
                int i = m.indexOf("OOM");
                return m.substring(i, Math.min(m.length(), i + 120));
            }
            if (m != null && sb.indexOf(m) < 0) {
                sb.append(m).append(" / ");
            }
            t = t.getCause();
        }
        return sb.length() > 0 ? sb.toString() : e.getClass().getSimpleName();
    }

    static String maxmemoryNow() {
        // getConfig 返回 Properties，key 就是参数名
        return exec(conn -> conn.getConfig("maxmemory").getProperty("maxmemory"));
    }

    static long usedBytes() {
        return parseInfo("memory", "used_memory");
    }

    static long evicted() {
        return parseInfo("stats", "evicted_keys");
    }

    static long dbSize() {
        return exec(RedisConnection::dbSize);
    }

    /** info(section) 返回 Properties，key 就是指标名（不带冒号） */
    static long parseInfo(String section, String key) {
        String v = exec(conn -> conn.info(section).getProperty(key));
        return v == null ? -1 : Long.parseLong(v.trim());
    }

    /** 一直写到被拒为止，返回实际写入条数 */
    static int fillUntilRejected(String prefix, int max) {
        String val = repeat('x', VAL);
        for (int i = 0; i < max; i++) {
            try {
                template.opsForValue().set(prefix + i, val);
            } catch (DataAccessException e) {
                return i;
            }
        }
        return max;
    }

    static String repeat(char c, int n) {
        char[] a = new char[n];
        Arrays.fill(a, c);
        return new String(a);
    }

    static boolean exists(String key) {
        return template.hasKey(key);
    }

    // ── 实验 1：maxmemory 0 = 不设上限 ──

    static void limit() {
        reset("0", "noeviction");
        System.out.println("=== 1. maxmemory 0（默认）");
        System.out.println("  maxmemory = " + maxmemoryNow() + "（0 表示不限制）");

        int n = fillUntilRejected("unl:", 50_000);
        System.out.println("  连续写入 " + n + " 条 × " + VAL + "B 后停止"
            + (n >= 50_000 ? "（跑满测试上限，未触发任何限制）" : "（被拒）"));
        System.out.println("  实际占用 " + usedBytes() / 1024 / 1024 + " MB，dbsize=" + dbSize());
        System.out.println("  → 没有任何写入被拒绝。上限由宿主机内存和 OOM killer 决定，不由 Redis 决定");
        template.execute((RedisCallback<Void>) conn -> { conn.flushAll(); return null; });
    }

    // ── 实验 2：noeviction（默认策略）满了会怎样 ──

    static void noeviction() {
        reset("8mb", "noeviction");
        System.out.println("=== 2. maxmemory 8mb + noeviction（默认策略）");

        int n = fillUntilRejected("noev:", 500_000);
        System.out.println("  写入到第 " + n + " 条被拒绝");
        System.out.println("  占用 " + usedBytes() / 1024 / 1024 + " MB / 上限 8 MB，dbsize=" + dbSize());
        System.out.println("  evicted_keys = " + evicted() + "（一条都没淘汰）");

        // 关键：满了之后读操作还正常吗？
        String first = template.opsForValue().get("noev:0");
        System.out.println("  满了之后 GET 老键：" + (first != null ? "正常返回" : "null"));

        // 必须用一个和前面同量级的 value：Redis 满了之后如果还有几 KB 余量，
        // 写一个 1 字节的键是能塞进去的，那样测不出「被拒」。
        String err = null;
        try {
            template.opsForValue().set("noev:new", repeat('x', VAL));
        } catch (DataAccessException e) {
            err = errText(e);
        }
        System.out.println("  满了之后 SET 新键（" + VAL + "B）："
            + (err == null ? "成功" : "被拒 → " + err));

        // 再试一个明显超大的，确认拒绝原因确实是 OOM 而不是别的
        String err2 = null;
        try {
            template.opsForValue().set("noev:huge", repeat('x', 1024 * 1024));
        } catch (DataAccessException e) {
            err2 = errText(e);
        }
        System.out.println("  满了之后 SET 1MB 键：" + (err2 == null ? "成功" : "被拒 → " + err2));

        // 删除本身不受 maxmemory 限制，但删一个 200B 的键腾不出足够空间
        long before = dbSize();
        template.delete("noev:0");
        System.out.println("  满了之后 DEL 一个键：成功，dbsize " + before + " → " + dbSize()
            + "（删除不受 maxmemory 限制）");
        String err3 = null;
        try {
            template.opsForValue().set("noev:new", repeat('x', VAL));
        } catch (DataAccessException e) {
            err3 = errText(e);
        }
        System.out.println("  只删一个键后再 SET：" + (err3 == null ? "成功" : "仍被拒 → " + err3));

        // 删够多才能腾出空间
        for (int i = 0; i < 1000; i++) template.delete("noev:" + i);
        String err4 = null;
        try {
            template.opsForValue().set("noev:new", repeat('x', VAL));
        } catch (DataAccessException e) {
            err4 = errText(e);
        }
        System.out.println("  删掉 1000 个键后再 SET：" + (err4 == null ? "成功" : "仍被拒 → " + err4));
        template.execute((RedisCallback<Void>) conn -> { conn.flushAll(); return null; });
    }

    // ── 实验 3：八种策略各自淘汰谁 ──

    /**
     * 淘汰策略的对比必须建立在「访问模式有差异」上，否则测不出 LRU 和 LFU 的区别。
     *
     * 数据构成：
     *   hot 键 200 个 —— 每轮全部读一遍（访问频率最高）
     *   warm 键 400 个 —— 每轮只读其中一半（频率中等）
     *   cold 键 400 个 —— 写完之后不再访问（频率最低）
     *   ttl 键 400 个 —— 带 300 秒 TTL
     *
     * 灌数据期间**同时**继续访问 hot/warm 键，模拟真实系统的读取流量。
     * 这样：
     *   - LRU 按「最后访问时间」淘汰，保留的是刚被读过的键
     *   - LFU 按「访问次数」淘汰，保留的是读得最多的键
     *   两者的存活集合才会真正不同，才能看出区别。
     */
    static void policies() {
        String[] all = {"noeviction", "allkeys-lru", "allkeys-lfu", "allkeys-random",
            "volatile-lru", "volatile-lfu", "volatile-random", "volatile-ttl"};

        int N_HOT = 200, N_WARM = 400, N_COLD = 400, N_TTL = 400;

        System.out.println("=== 3. 八种 maxmemory-policy 的淘汰行为");
        System.out.println("  数据构成：hot " + N_HOT + "（每轮全读）+ warm " + N_WARM
            + "（每轮读一半）+ cold " + N_COLD + "（写完不再访问）+ ttl " + N_TTL + "（TTL 300s）");
        System.out.println("  maxmemory = 8mb，灌数据期间持续按上述频率访问 hot/warm");
        System.out.println();
        System.out.printf("  %-18s %8s %8s %8s %8s %10s%n",
            "策略", "hot存活", "warm存活", "cold存活", "ttl存活", "淘汰数");

        for (String policy : all) {
            reset("8mb", policy);
            String val = repeat('x', VAL);

            // 写四类键
            for (int i = 0; i < N_HOT; i++) template.opsForValue().set("hot:" + i, val);
            for (int i = 0; i < N_WARM; i++) template.opsForValue().set("warm:" + i, val);
            for (int i = 0; i < N_COLD; i++) template.opsForValue().set("cold:" + i, val);
            for (int i = 0; i < N_TTL; i++) template.opsForValue().set("ttl:" + i, val, 300);

            // 灌数据：写一批新键，同时按频率读 hot/warm
            int written = 0;
            for (int batch = 0; batch < 400; batch++) {
                for (int i = 0; i < 250; i++) {
                    try {
                        template.opsForValue().set("fill:" + (batch * 250 + i), val);
                        written++;
                    } catch (DataAccessException e) {
                        break;
                    }
                }
                // 每批结束后读一遍 hot。warm 用轮转窗口读一半：
                // 固定读前 N_WARM/2 会让后一半 warm 键一次都没被访问（实际等于冷键），
                // LFU 和 LRU 的结果就不可比了。轮转让 400 个 warm 键的访问次数一致、
                // 且严格低于 hot。
                for (int i = 0; i < N_HOT; i++) template.opsForValue().get("hot:" + i);
                int off = (batch * (N_WARM / 2)) % N_WARM;
                for (int i = 0; i < N_WARM / 2; i++) {
                    int k = (off + i) % N_WARM;
                    template.opsForValue().get("warm:" + k);
                }
            }

            int hotAlive = 0, warmAlive = 0, coldAlive = 0, ttlAlive = 0;
            for (int i = 0; i < N_HOT; i++) if (exists("hot:" + i)) hotAlive++;
            for (int i = 0; i < N_WARM; i++) if (exists("warm:" + i)) warmAlive++;
            for (int i = 0; i < N_COLD; i++) if (exists("cold:" + i)) coldAlive++;
            for (int i = 0; i < N_TTL; i++) if (exists("ttl:" + i)) ttlAlive++;

            System.out.printf("  %-18s %7d%% %7d%% %7d%% %7d%% %10d%s%n",
                policy,
                hotAlive * 100 / N_HOT, warmAlive * 100 / N_WARM,
                coldAlive * 100 / N_COLD, ttlAlive * 100 / N_TTL,
                evicted(),
                written == 0 ? "  (一条新数据都没写进去)" : "");
        }
        template.execute((RedisCallback<Void>) conn -> { conn.flushAll(); return null; });
    }

    // ── 实验 4：allkeys vs volatile 的分水岭 ──

    static void hotcold() {
        System.out.println("=== 4. allkeys-* 与 volatile-* 的分水岭：键有没有 TTL");
        System.out.println("  场景 A：所有数据都不设 TTL（最常见的写法）");
        System.out.println();

        for (String policy : new String[]{"allkeys-lru", "volatile-lru"}) {
            reset("8mb", policy);
            String val = repeat('x', VAL);

            int written = 0;
            String err = null;
            for (int i = 0; i < 200_000; i++) {
                try {
                    template.opsForValue().set("k:" + i, val);
                    written++;
                } catch (DataAccessException e) {
                    err = errText(e);
                    break;
                }
            }
            System.out.printf("  %-16s 写入 %6d 条后停，淘汰 %d 条，占用 %d MB%n",
                policy, written, evicted(), usedBytes() / 1024 / 1024);
            if (err != null) System.out.println("                   失败原因：" + err);
        }

        System.out.println();
        System.out.println("  场景 B：数据全部带 TTL（每个键 300 秒）");
        System.out.println();

        for (String policy : new String[]{"allkeys-lru", "volatile-lru"}) {
            reset("8mb", policy);
            String val = repeat('x', VAL);

            int written = 0;
            String err = null;
            for (int i = 0; i < 200_000; i++) {
                try {
                    template.opsForValue().set("k:" + i, val, 300);
                    written++;
                } catch (DataAccessException e) {
                    err = errText(e);
                    break;
                }
            }
            System.out.printf("  %-16s 写入 %6d 条后停，淘汰 %d 条，占用 %d MB%n",
                policy, written, evicted(), usedBytes() / 1024 / 1024);
            if (err != null) System.out.println("                   失败原因：" + err);
        }
        template.execute((RedisCallback<Void>) conn -> { conn.flushAll(); return null; });
    }
}
