package lab;

import org.eclipse.jetty.server.Server;
import org.eclipse.jetty.server.Request;
import org.eclipse.jetty.server.handler.AbstractHandler;
import org.eclipse.jetty.util.thread.QueuedThreadPool;
import redis.clients.jedis.Jedis;
import redis.clients.jedis.JedisPool;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 秒杀 HTTP 服务，给 k6 压测打。
 *
 * 跑法：mvn -q compile exec:java -Dexec.mainClass=lab.SeckillServer
 *
 * 路由：
 *   GET  /ping                    健康检查，量压测工具与 HTTP 框架的上限
 *   POST /seckill?uid=xxx         抢购，返回 JSON
 *   GET  /stats                   服务端计数器
 *   POST /reset?stock=N           重置库存
 *
 * 用 Jetty 而不是 JDK 自带的 HttpServer：后者在约 5000 RPS 就开始连接拒绝，
 * 瓶颈在 HTTP 层，压出来的数字没法归因到业务。
 */
public class SeckillServer {

    static final int PORT = 8099;
    static final String STOCK_KEY = "seckill:stock:item1";
    static final String BOUGHT_KEY = "seckill:bought:item1";
    static final String BUCKET_KEY = "seckill:bucket";

    // 压测参数：容量 200、补充 1000/s
    static final int BUCKET_CAPACITY = 200;
    static final double BUCKET_RATE = 1000;
    static final int LIMIT = 1;

    static JedisPool pool;
    static String bucketLua, seckillLua;

    static final AtomicLong ok = new AtomicLong();
    static final AtomicLong soldOut = new AtomicLong();
    static final AtomicLong overLimit = new AtomicLong();
    static final AtomicLong limited = new AtomicLong();
    static final AtomicLong noStock = new AtomicLong();

    public static void main(String[] a) throws Exception {
        pool = Env.pool(800);
        bucketLua = Env.readResource("token_bucket.lua");
        seckillLua = Env.readResource("seckill.lua");

        try (Jedis j = pool.getResource()) {
            j.ping();
            if (j.get(STOCK_KEY) == null) j.set(STOCK_KEY, "100");
        }

        // 线程池给足，别让线程数成为假瓶颈
        QueuedThreadPool threads = new QueuedThreadPool(256, 32);
        Server server = new Server(threads);
        // 必须显式加 connector，否则 Jetty 起来了但不监听任何端口
        org.eclipse.jetty.server.ServerConnector connector =
                new org.eclipse.jetty.server.ServerConnector(server);
        connector.setPort(PORT);
        connector.setAcceptQueueSize(1024);
        server.addConnector(connector);
        server.setHandler(new Handler());
        server.start();

        System.out.println("SeckillServer (Jetty) 监听 :" + PORT
                + "（桶容量 " + BUCKET_CAPACITY + "、速率 " + BUCKET_RATE + "/s、限购 " + LIMIT + "）");
        server.join();
    }

    static class Handler extends AbstractHandler {

        @Override
        public void handle(String target, Request base, HttpServletRequest req,
                         HttpServletResponse resp) throws IOException {
            try {
                String path = target.split("\\?")[0];

                if ("/ping".equals(path)) {
                    write(resp, 200, "pong");
                } else if ("/stats".equals(path)) {
                    write(resp, 200, String.format(
                        "{\"ok\":%d,\"soldOut\":%d,\"overLimit\":%d,\"limited\":%d,\"noStock\":%d}",
                        ok.get(), soldOut.get(), overLimit.get(), limited.get(), noStock.get()));
                } else if ("/reset".equals(path)) {
                    int stock = intParam(req, "stock", 100);
                    try (Jedis j = pool.getResource()) {
                        j.set(STOCK_KEY, String.valueOf(stock));
                        j.del(BOUGHT_KEY);
                        j.del(BUCKET_KEY);
                    }
                    ok.set(0); soldOut.set(0); overLimit.set(0); limited.set(0); noStock.set(0);
                    write(resp, 200, "reset stock=" + stock);
                } else if ("/seckill".equals(path)) {
                    if (!"POST".equalsIgnoreCase(req.getMethod())) {
                        write(resp, 405, "{\"code\":-9}");
                        return;
                    }
                    String uid = req.getParameter("uid");
                    if (uid == null) {
                        write(resp, 400, "{\"code\":-9}");
                        return;
                    }
                    seckill(req, resp, uid);
                } else {
                    write(resp, 404, "{\"code\":-9}");
                }
            } catch (Exception e) {
                write(resp, 500, "{\"code\":-8}");
            }
        }

        void seckill(HttpServletRequest req, HttpServletResponse resp, String uid)
                throws IOException {
            try (Jedis j = pool.getResource()) {
                // 第一层：令牌桶
                long token = (Long) j.eval(bucketLua, List.of(BUCKET_KEY),
                        List.of(String.valueOf(BUCKET_CAPACITY), String.valueOf(BUCKET_RATE),
                                "1", String.valueOf(System.currentTimeMillis() / 1000.0)));
                if (token == 0) {
                    limited.incrementAndGet();
                    write(resp, 429, "{\"code\":-3}");
                    return;
                }

                // 第二层：原子扣减 + 限购
                List<?> r = (List<?>) j.eval(seckillLua, List.of(STOCK_KEY, BOUGHT_KEY),
                        List.of(uid, "1", String.valueOf(LIMIT)));
                long code = (Long) r.get(0);
                if (code == 1) {
                    ok.incrementAndGet();
                    write(resp, 200, "{\"code\":1}");
                } else if (code == 0) {
                    soldOut.incrementAndGet();
                    write(resp, 410, "{\"code\":0}");
                } else if (code == -1) {
                    overLimit.incrementAndGet();
                    write(resp, 403, "{\"code\":-1}");
                } else {
                    noStock.incrementAndGet();
                    write(resp, 503, "{\"code\":-2}");
                }
            }
        }

        int intParam(HttpServletRequest req, String name, int def) {
            String v = req.getParameter(name);
            return v == null ? def : Integer.parseInt(v);
        }

        void write(HttpServletResponse resp, int status, String body) throws IOException {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            resp.setStatus(status);
            resp.setContentType("application/json; charset=utf-8");
            resp.setContentLength(b.length);
            try (OutputStream os = resp.getOutputStream()) {
                os.write(b);
            }
        }
    }
}
