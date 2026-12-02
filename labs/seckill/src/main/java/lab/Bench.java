package lab;

import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 防超卖 + 用户限购 + 高并发：四个场景，每个都能复现出数字。
 *
 * 跑法：mvn -q compile exec:java -Dexec.mainClass=lab.Bench
 * 依赖：Redis 在 6380（docker run -d -p 6380:6379 --name redis-lab redis:7-alpine）
 */
public class Bench {

    static final String STOCK_KEY = "seckill:stock:item1";
    static final String BOUGHT_KEY = "seckill:bought:item1";
    static final String BUCKET_KEY = "seckill:bucket";

    static final int STOCK = 100;      // 库存
    static final int USERS = 2000;     // 抢购人数
    static final int LIMIT = 1;        // 每人限购

    public static void main(String[] a) throws Exception {
        JedisPool pool = Env.pool(400);
        try (Jedis j = pool.getResource()) {
            j.ping();
        } catch (Exception e) {
            System.err.println("连不上 Redis " + Env.REDIS_HOST + ":" + Env.REDIS_PORT);
            throw e;
        }

        System.out.println("库存 " + STOCK + " 件，" + USERS + " 个用户并发抢，每人限购 " + LIMIT);

        scenario1_oversell(pool);
        scenario2_purchase_limit(pool);
        scenario3_rate_limit(pool);
        scenario4_full_pipeline(pool);

        pool.close();
    }

    // ─────────────────────────────────────────────────────────────
    // 场景 1：防超卖 —— 没有原子扣减会怎样
    // ─────────────────────────────────────────────────────────────
    static void scenario1_oversell(JedisPool pool) throws Exception {
        System.out.println("\n=== 场景 1：防超卖");

        // 1a. 先 GET 再 DECR：两次往返，中间能插进别的请求
        resetStock(pool);
        AtomicInteger ok = new AtomicInteger();
        long t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                String v = j.get(STOCK_KEY);
                if (v != null && Integer.parseInt(v) > 0) {
                    j.decr(STOCK_KEY);
                    ok.incrementAndGet();
                }
            }
        });
        report("先 GET 再 DECR（两次往返）", ok.get(), leftStock(pool), t0);

        // 1b. 无条件 DECR：一条命令，但没有「够不够」的判断
        resetStock(pool);
        ok.set(0);
        t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                j.decr(STOCK_KEY);
                ok.incrementAndGet();
            }
        });
        report("无条件 DECR", ok.get(), leftStock(pool), t0);

        // 1c. Lua 原子扣减：判断和扣减在同一个脚本里
        resetStock(pool);
        String seckill = Env.readResource("seckill.lua");
        AtomicInteger ok3 = new AtomicInteger();
        t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                List<?> r = (List<?>) j.eval(seckill,
                        List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of("u" + i, "1", String.valueOf(Integer.MAX_VALUE)));
                if (((Long) r.get(0)) == 1) ok3.incrementAndGet();
            }
        });
        report("Lua 原子扣减", ok3.get(), leftStock(pool), t0);
    }

    // ─────────────────────────────────────────────────────────────
    // 场景 2：用户限购 —— 累计限购，不是只防重复
    // ─────────────────────────────────────────────────────────────
    static void scenario2_purchase_limit(JedisPool pool) throws Exception {
        System.out.println("\n=== 场景 2：用户限购（每人最多买 " + LIMIT + " 件）");

        String seckill = Env.readResource("seckill.lua");

        // 2a. 同一用户连抢 10 次
        resetStock(pool);
        AtomicInteger success = new AtomicInteger();
        AtomicInteger rejected = new AtomicInteger();
        try (Jedis j = pool.getResource()) {
            for (int i = 0; i < 10; i++) {
                List<?> r = (List<?>) j.eval(seckill,
                        List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of("same-user", "1", String.valueOf(LIMIT)));
                if (((Long) r.get(0)) == 1) success.incrementAndGet();
                else rejected.incrementAndGet();
            }
        }
        System.out.printf("  同一用户连抢 10 次：成功 %d、拒绝 %d，库存剩 %d%n",
                success.get(), rejected.get(), leftStock(pool));

        // 2b. 一个用户想一次买 5 件，限购 1 —— 必须整单拒绝，不能只扣一部分
        resetStock(pool);
        try (Jedis j = pool.getResource()) {
            List<?> r = (List<?>) j.eval(seckill,
                    List.of(STOCK_KEY, BOUGHT_KEY),
                    List.of("bulk-user", "5", String.valueOf(LIMIT)));
            System.out.printf("  一次买 5 件（限购 1）：code=%d，库存剩 %d（应为 %d）%n",
                    (Long) r.get(0), leftStock(pool), STOCK);
        }

        // 2c. 累计限购 3：分三次各买 1 件，第 4 次被拒
        resetStock(pool);
        try (Jedis j = pool.getResource()) {
            j.del(BOUGHT_KEY);
            int bought = 0;
            for (int i = 0; i < 4; i++) {
                List<?> r = (List<?>) j.eval(seckill,
                        List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of("cum-user", "1", "3"));
                if (((Long) r.get(0)) == 1) bought++;
            }
            System.out.printf("  限购 3，连抢 4 次：成功 %d 次（应为 3）%n", bought);
        }

        // 2d. 2000 人抢 100 件，限购 1 —— 不能有人买到 2 件
        resetStock(pool);
        try (Jedis j = pool.getResource()) { j.del(BOUGHT_KEY); }
        AtomicInteger winners = new AtomicInteger();
        Env.blast(USERS, i -> {
            try (Jedis j = pool.getResource()) {
                List<?> r = (List<?>) j.eval(seckill,
                        List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of("u" + i, "1", String.valueOf(LIMIT)));
                if (((Long) r.get(0)) == 1) winners.incrementAndGet();
            }
        });
        int left = leftStock(pool);
        long distinct;
        try (Jedis j = pool.getResource()) { distinct = j.hlen(BOUGHT_KEY); }
        System.out.printf("  %d 人抢 %d 件：成功 %d 单、库存剩 %d、去重用户 %d%n",
                USERS, STOCK, winners.get(), left, distinct);
        System.out.println("  " + (winners.get() == STOCK && left == 0 && distinct == STOCK
                ? "[OK] 恰好卖完，无人超买" : "[BAD] 有问题"));
    }

    // ─────────────────────────────────────────────────────────────
    // 场景 3：令牌桶限流 —— 它管速率，不管总量
    // ─────────────────────────────────────────────────────────────
    static void scenario3_rate_limit(JedisPool pool) throws Exception {
        System.out.println("\n=== 场景 3：令牌桶（容量 10、补充 5/s）");
        String bucket = Env.readResource("token_bucket.lua");

        try (Jedis j = pool.getResource()) { j.del(BUCKET_KEY); }

        // 3a. 突发：容量决定一次能放多少
        int burst = 0;
        try (Jedis j = pool.getResource()) {
            for (int i = 0; i < 30; i++) {
                if (take(j, bucket, 10, 5) == 1) burst++;
            }
        }
        System.out.printf("  瞬间连打 30 次：放行 %d 次（容量 10）%n", burst);

        // 3b. 匀速：补充速率决定每秒放多少
        try (Jedis j = pool.getResource()) { j.del(BUCKET_KEY); }
        try (Jedis j = pool.getResource()) {
            for (int i = 0; i < 10; i++) take(j, bucket, 10, 5);   // 先打空
            Thread.sleep(1000);
            int after1s = 0;
            for (int i = 0; i < 20; i++) if (take(j, bucket, 10, 5) == 1) after1s++;
            System.out.printf("  打空后等 1s 再打 20 次：放行 %d 次（速率 5/s）%n", after1s);
        }

        // 3c. 关键反证：只限流、不扣库存 -> 超卖
        resetStock(pool);
        try (Jedis j = pool.getResource()) { j.del(BUCKET_KEY); }
        AtomicInteger passed = new AtomicInteger();
        AtomicInteger limited = new AtomicInteger();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                // 限流放行之后，直接 DECR —— 没有「够不够」的判断
                if (take(j, bucket, 500, 1000) == 0) { limited.incrementAndGet(); return; }
                passed.incrementAndGet();
                j.decr(STOCK_KEY);
            }
        });
        int left = leftStock(pool);
        System.out.printf("  只限流 + 扣减无判断：放行 %d、库存剩 %d%s%n",
                passed.get(), left,
                left < 0 ? "  [BAD] 超卖 " + (-left) + " 件" : "  [OK]");
    }

    // ─────────────────────────────────────────────────────────────
    // 场景 4：完整链路 —— 令牌桶 -> Lua 扣减 -> 结果
    // ─────────────────────────────────────────────────────────────
    static void scenario4_full_pipeline(JedisPool pool) throws Exception {
        System.out.println("\n=== 场景 4：完整链路（令牌桶 + Lua 扣减 + 限购）");

        String bucket = Env.readResource("token_bucket.lua");
        String seckill = Env.readResource("seckill.lua");
        resetStock(pool);
        try (Jedis j = pool.getResource()) { j.del(BUCKET_KEY); j.del(BOUGHT_KEY); }

        AtomicInteger limited = new AtomicInteger();
        AtomicInteger soldOut = new AtomicInteger();
        AtomicInteger overLimit = new AtomicInteger();
        AtomicInteger success = new AtomicInteger();

        long t0 = System.nanoTime();
        Env.blast(200, i -> {
            try (Jedis j = pool.getResource()) {
                // 第一层：限流，挡住超额流量
                if (take(j, bucket, 500, 1000) == 0) { limited.incrementAndGet(); return; }

                // 第二层：原子扣减 + 限购
                List<?> r = (List<?>) j.eval(seckill,
                        List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of("u" + i, "1", String.valueOf(LIMIT)));
                long code = (Long) r.get(0);
                if (code == 1) success.incrementAndGet();
                else if (code == 0) soldOut.incrementAndGet();
                else if (code == -1) overLimit.incrementAndGet();
            }
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;

        int left = leftStock(pool);
        System.out.printf("  令牌桶拒绝 %d、库存不足 %d、超限购 %d、成功 %d%n",
                limited.get(), soldOut.get(), overLimit.get(), success.get());
        System.out.printf("  库存剩 %d，耗时 %d ms%n", left, ms);
        System.out.println("  " + (left == 0 && success.get() == STOCK
                ? "[OK] 恰好卖完，无超卖" : "[BAD] 不一致"));
    }

    // ── 工具 ──

    static int take(Jedis j, String script, int cap, int rate) {
        return (int) (long) (Long) j.eval(script, List.of(BUCKET_KEY),
                List.of(String.valueOf(cap), String.valueOf(rate), "1",
                        String.valueOf(Env.now())));
    }

    static void resetStock(JedisPool pool) {
        try (Jedis j = pool.getResource()) {
            j.set(STOCK_KEY, String.valueOf(STOCK));
        }
    }

    static int leftStock(JedisPool pool) {
        try (Jedis j = pool.getResource()) {
            String v = j.get(STOCK_KEY);
            return v == null ? -999 : Integer.parseInt(v);
        }
    }

    static void report(String name, int ok, int left, long t0) {
        int sold = STOCK - left;
        String verdict = left < 0 ? "[BAD] 超卖 " + (-left) + " 件"
                : (left > 0 ? "[BAD] 只卖出 " + sold + " 件，剩 " + left : "[OK] 恰好卖完");
        System.out.printf("  %-28s 成功 %4d、库存剩 %5d、%4d ms  %s%n",
                name, ok, left, (System.nanoTime() - t0) / 1_000_000, verdict);
    }
}
