package lab;

import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 用户限购的两种写法：限购 1 张（set）与限购 2 张（hash 计数）。
 *
 * 跑法：mvn -q compile exec:java -Dexec.mainClass=lab.LimitBench
 * 依赖：Redis 在 6380（docker run -d --name redis-lab -p 6380:6379 redis:7-alpine）
 *
 * 核心结论：
 *   限购 1 张可以用 set（只判断「买过没有」）；
 *   限购 2 张必须用 hash 记数量，set 表达不了「已买 1 张还是 2 张」。
 */
public class LimitBench {

    static final String STOCK = "seckill:stock:item1";
    static final String BOUGHT_SET = "seckill:bought:item1";   // 限购 1 张用
    static final String BOUGHT_HASH = "seckill:bought2:item1"; // 限购 2 张用

    public static void main(String[] a) throws Exception {
        JedisPool pool = Env.pool(400);
        try (Jedis j = pool.getResource()) {
            j.ping();
        } catch (Exception e) {
            System.err.println("连不上 Redis " + Env.REDIS_HOST + ":" + Env.REDIS_PORT);
            throw e;
        }

        String lua1 = Env.readResource("limit_1.lua");
        String lua2 = Env.readResource("limit_2.lua");

        limitOne(pool, lua1);
        limitTwo(pool, lua2);

        pool.close();
    }

    // ─────────────────────────────────────────────────────────────
    // 限购 1 张
    // ─────────────────────────────────────────────────────────────
    static void limitOne(JedisPool pool, String lua) throws Exception {
        System.out.println("=== 限购 1 张（set 判断「买过没有」）");

        // 1a. 同一用户连抢 10 次
        reset(pool, BOUGHT_SET);
        int ok = 0, rejected = 0;
        try (Jedis j = pool.getResource()) {
            for (int i = 0; i < 10; i++) {
                long code = call1(j, lua, "same-user", 1);
                if (code == 1) ok++; else rejected++;
            }
            System.out.printf("  同一用户连抢 10 次：成功 %d、拒绝 %d、库存剩 %d%n",
                    ok, rejected, stock(pool));
        }

        // 1b. 想一次买 2 张 —— 必须被拒，否则限购形同虚设
        reset(pool, BOUGHT_SET);
        try (Jedis j = pool.getResource()) {
            long code = call1(j, lua, "greedy-user", 2);
            System.out.printf("  一次买 2 张：code=%d（-3 = want 非法）、库存剩 %d（应为 100）%n",
                    code, stock(pool));
        }

        // 1c. 200 用户抢 100 张
        reset(pool, BOUGHT_SET);
        AtomicInteger success = new AtomicInteger();
        AtomicInteger overLimit = new AtomicInteger();
        long t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                long code = call1(j, lua, "u" + i, 1);
                if (code == 1) success.incrementAndGet();
                else if (code == -1) overLimit.incrementAndGet();
            }
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;
        int left = stock(pool);
        long distinct;
        try (Jedis j = pool.getResource()) { distinct = j.scard(BOUGHT_SET); }
        System.out.printf("  200 用户抢 100 张：成功 %d、库存剩 %d、去重用户 %d、%d ms%n",
                success.get(), left, distinct, ms);
        System.out.println("  " + (success.get() == 100 && left == 0 && distinct == 100
                ? "[OK] 恰好卖完，无人超买"
                : "[BAD] 数字对不上"));
    }

    // ─────────────────────────────────────────────────────────────
    // 限购 2 张
    // ─────────────────────────────────────────────────────────────
    static void limitTwo(JedisPool pool, String lua) throws Exception {
        System.out.println("\n=== 限购 2 张（hash 记「已买几张」）");

        // 2a. 同一用户分三次各买 1 张 —— 第三次必须被拒
        reset(pool, BOUGHT_HASH);
        try (Jedis j = pool.getResource()) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 3; i++) {
                List<?> r = call2(j, lua, "cum-user", 1, 2);
                sb.append(String.format("第%d次 code=%d 已买=%d；", i + 1, (Long) r.get(0), (Long) r.get(2)));
            }
            System.out.printf("  分三次各买 1 张：%s 库存剩 %d（应为 98）%n", sb, stock(pool));
        }

        // 2b. 一次买 2 张 —— 应该成功
        reset(pool, BOUGHT_HASH);
        try (Jedis j = pool.getResource()) {
            List<?> r = call2(j, lua, "bulk-user", 2, 2);
            System.out.printf("  一次买 2 张：code=%d、已买=%d、库存剩 %d（应为 98）%n",
                    (Long) r.get(0), (Long) r.get(2), stock(pool));
        }

        // 2c. 库存只剩 1 张时想买 2 张 —— 必须整单拒，不能扣 1 张
        try (Jedis j = pool.getResource()) {
            j.set(STOCK, "1");
            j.del(BOUGHT_HASH);
            List<?> r = call2(j, lua, "half-user", 2, 2);
            System.out.printf("  库存 1 张时买 2 张：code=%d（0 = 库存不足）、库存剩 %d（应为 1，不能被扣成 0）%n",
                    (Long) r.get(0), stock(pool));
        }

        // 2d. 已买 1 张，再想一次买 2 张 —— 累计会到 3，必须拒
        reset(pool, BOUGHT_HASH);
        try (Jedis j = pool.getResource()) {
            call2(j, lua, "edge-user", 1, 2);          // 先买 1 张
            List<?> r = call2(j, lua, "edge-user", 2, 2);  // 再买 2 张 -> 1+2 > 2
            System.out.printf("  已买 1 张再买 2 张：code=%d（-1 = 超限购）、已买=%d、库存剩 %d（应为 99）%n",
                    (Long) r.get(0), (Long) r.get(2), stock(pool));
        }

        // 2e. 200 用户抢 100 张，每人限购 2 —— 单人也买不到第 3 张
        reset(pool, BOUGHT_HASH);
        AtomicInteger success = new AtomicInteger();
        AtomicInteger overLimit = new AtomicInteger();
        long t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                // 每人尝试连抢 3 次
                for (int k = 0; k < 3; k++) {
                    List<?> r = call2(j, lua, "u" + i, 1, 2);
                    long code = (Long) r.get(0);
                    if (code == 1) success.incrementAndGet();
                    else if (code == -1) { overLimit.incrementAndGet(); break; }
                    else if (code == 0) break;
                }
            }
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;
        int left = stock(pool);
        long users, totalBought;
        try (Jedis j = pool.getResource()) {
            users = j.hlen(BOUGHT_HASH);
            long sum = 0;
            for (String v : j.hvals(BOUGHT_HASH)) sum += Long.parseLong(v);
            totalBought = sum;
        }
        System.out.printf("  200 用户各抢 3 次（限购 2）：成功 %d 单、库存剩 %d、参与用户 %d、总卖出 %d、%d ms%n",
                success.get(), left, users, totalBought, ms);
        boolean sane = left >= 0 && totalBought == 100 - left && totalBought == success.get();
        System.out.println("  " + (sane
                ? "[OK] 卖出总数 = 成功单数，无超卖"
                : "[BAD] 数字对不上"));

        // 2f. 关键对照：把 hash 换成 set，限购 2 张会怎样
        System.out.println("\n  对照：用 set 实现「限购 2 张」会怎样");
        reset(pool, BOUGHT_SET);
        int setOk = 0;
        try (Jedis j = pool.getResource()) {
            for (int i = 0; i < 3; i++) {
                // 错误写法：只判断「买过没有」，买过就拒 —— 实际只能买 1 张
                if (j.sismember(BOUGHT_SET, "set-user")) continue;
                j.decr(STOCK);
                j.sadd(BOUGHT_SET, "set-user");
                setOk++;
            }
            System.out.printf("    同一用户想买 2 张：实际成功 %d 次（set 只能做到限购 1 张）%n", setOk);
        }
    }

    // ── 工具 ──

    static long call1(Jedis j, String lua, String uid, int want) {
        List<?> r = (List<?>) j.eval(lua, List.of(STOCK, BOUGHT_SET),
                List.of(uid, String.valueOf(want)));
        return (Long) r.get(0);
    }

    static List<?> call2(Jedis j, String lua, String uid, int want, int limit) {
        return (List<?>) j.eval(lua, List.of(STOCK, BOUGHT_HASH),
                List.of(uid, String.valueOf(want), String.valueOf(limit)));
    }

    static void reset(JedisPool pool, String boughtKey) {
        try (Jedis j = pool.getResource()) {
            j.set(STOCK, "100");
            j.del(BOUGHT_SET);
            j.del(BOUGHT_HASH);
        }
    }

    static int stock(JedisPool pool) {
        try (Jedis j = pool.getResource()) {
            String v = j.get(STOCK);
            return v == null ? -999 : Integer.parseInt(v);
        }
    }
}
