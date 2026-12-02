package lab;

import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;
import redis.clients.jedis.JedisPoolConfig;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/** 公共的 Redis / 压测脚手架 */
final class Env {
    static final String REDIS_HOST = "127.0.0.1";
    static final int REDIS_PORT = 6380;

    static String readResource(String name) {
        try (InputStream in = Env.class.getResourceAsStream("/" + name)) {
            if (in == null) throw new IllegalStateException("资源不存在: " + name);
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    static JedisPool pool(int maxTotal) {
        var cfg = new JedisPoolConfig();
        cfg.setMaxTotal(maxTotal);
        cfg.setMaxIdle(maxTotal);
        return new JedisPool(cfg, REDIS_HOST, REDIS_PORT);
    }

    interface Job { void run(int i) throws Exception; }

    /** 用 latch 让所有线程尽量同时开始，否则测出来的并发是假的 */
    static void blast(int threads, Job job) throws Exception {
        ExecutorService es = Executors.newFixedThreadPool(threads);
        CountDownLatch start = new CountDownLatch(1);
        List<Future<?>> fs = new ArrayList<>();
        for (int i = 0; i < threads; i++) {
            final int idx = i;
            fs.add(es.submit(() -> {
                start.await();
                job.run(idx);
                return null;
            }));
        }
        start.countDown();
        for (Future<?> f : fs) f.get();
        es.shutdown();
    }

    static long now() {
        return System.currentTimeMillis() / 1000L;
    }

    private Env() {}
}
