package lab;

import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 同一用户的 N 个请求并发打进来（连点、重试、多端同时点），限购守不守得住。
 *
 * 这个场景是限购唯一有意义的地方：串行重试靠「买过就拒」就能挡，
 * 真正会超买的是同一用户的多个请求同时通过检查。
 */
public class SameUser {

    public static void main(String[] a) throws Exception {
        JedisPool pool = Env.pool(200);
        String lua = Env.readResource("seckill.lua");

        System.out.println("同一用户并发抢，每次买 1 件，看累计已买会不会超过上限");

        for (int limit : new int[]{1, 2, 3}) {
            for (int concurrency : new int[]{2, 5, 20}) {
                try (Jedis j = pool.getResource()) {
                    j.set("s:stock", "100");
                    j.del("s:bought");
                }

                AtomicInteger ok = new AtomicInteger();
                Env.blast(concurrency, i -> {
                    try (Jedis j = pool.getResource()) {
                        List<?> r = (List<?>) j.eval(lua,
                                List.of("s:stock", "s:bought"),
                                List.of("same-uid", "1", String.valueOf(limit)));
                        if (((Long) r.get(0)) == 1) ok.incrementAndGet();
                    }
                });

                int bought;
                try (Jedis j = pool.getResource()) {
                    String v = j.hget("s:bought", "same-uid");
                    bought = v == null ? 0 : Integer.parseInt(v);
                }

                int expected = Math.min(limit, concurrency);
                boolean good = ok.get() == expected && bought == ok.get();
                System.out.printf("  限购 %d、同一用户 %2d 并发：成功 %d、实际已买 %d  期望 %d  %s%n",
                        limit, concurrency, ok.get(), bought, expected,
                        good ? "[OK]" : "[BAD]");
            }
        }

        // 对照：把限购判断和扣减拆成两步（模拟「先查再扣」的错误实现）
        System.out.println("\n对照：拆成「先查限购、再扣减」两步（非原子）");
        for (int concurrency : new int[]{2, 5, 20}) {
            try (Jedis j = pool.getResource()) {
                j.set("s:stock", "100");
                j.del("s:bought");
            }
            AtomicInteger ok = new AtomicInteger();
            Env.blast(concurrency, i -> {
                try (Jedis j = pool.getResource()) {
                    // 第一步：查已买
                    String v = j.hget("s:bought", "same-uid");
                    int bought = v == null ? 0 : Integer.parseInt(v);
                    if (bought + 1 > 2) return;          // 限购 2
                    // 窗口：这里别的线程也查到了同样的 bought
                    j.decr("s:stock");
                    j.hincrBy("s:bought", "same-uid", 1);
                    ok.incrementAndGet();
                }
            });
            int bought;
            try (Jedis j = pool.getResource()) {
                String v = j.hget("s:bought", "same-uid");
                bought = v == null ? 0 : Integer.parseInt(v);
            }
            System.out.printf("  限购 2、同一用户 %2d 并发：成功 %d、实际已买 %d  %s%n",
                    concurrency, ok.get(), bought,
                    bought <= 2 ? "[OK]" : "[BAD] 超买 " + (bought - 2) + " 件");
        }

        pool.close();
    }
}
