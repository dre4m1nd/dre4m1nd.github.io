package lab;

import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;

/** 作用：验证 volatile-* 淘汰失败的原因——TTL 键占比太低时，采样找不到 TTL 键 */
public class VCheck2 {
    static StringRedisTemplate t;

    public static void main(String[] a) {
        LettuceConnectionFactory f = new LettuceConnectionFactory("127.0.0.1", 6380);
        f.afterPropertiesSet();
        t = new StringRedisTemplate(f);
        t.afterPropertiesSet();
        try {
            String val = "x".repeat(200);
            // 每个场景里，TTL 键占总键数的比例递增
            for (int ttlCount : new int[]{200, 1000, 3000, 10000}) {
                t.execute((RedisCallback<Void>) c -> {
                    c.flushAll();
                    c.setConfig("maxmemory", "8mb");
                    c.setConfig("maxmemory-policy", "volatile-lru");
                    c.resetConfigStats();
                    return null;
                });

                for (int i = 0; i < ttlCount; i++) t.opsForValue().set("ttl:" + i, val, 3000);

                int written = 0;
                for (int i = 0; i < 100_000; i++) {
                    try {
                        t.opsForValue().set("fill:" + i, val);
                        written++;
                    } catch (DataAccessException e) {
                        break;
                    }
                }
                long ev = t.execute((RedisCallback<Long>) c ->
                    Long.parseLong(c.info("stats").getProperty("evicted_keys")));

                System.out.printf("TTL键 %5d 个，总键数约 %6d，TTL占比 %4d%%，写入 %6d 条，淘汰 %d%n",
                    ttlCount, ttlCount + written,
                    (int) (100.0 * ttlCount / (ttlCount + written)), written, ev);
            }
        } finally {
            t.execute((RedisCallback<Void>) c -> { c.close(); return null; });
            f.destroy();
        }
    }
}
