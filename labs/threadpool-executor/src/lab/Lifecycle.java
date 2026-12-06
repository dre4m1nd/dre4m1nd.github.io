package lab;

import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 空闲回收与关闭：核心线程默认不超时；shutdown 与 shutdownNow 对排队任务的处理完全不同。
 */
public class Lifecycle {

    static Runnable task(long ms, AtomicInteger done) {
        return () -> {
            try { Thread.sleep(ms); done.incrementAndGet(); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        };
    }

    public static void main(String[] args) throws Exception {
        System.out.println("=== 空闲回收（core=4，keepAlive=1s，空闲 2.5s）");
        AtomicInteger done = new AtomicInteger();

        ThreadPoolExecutor def = new ThreadPoolExecutor(4, 4, 1, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        for (int i = 0; i < 4; i++) def.execute(task(50, done));
        Thread.sleep(2500);
        System.out.printf("  默认                 poolSize=%d（核心线程不回收）%n", def.getPoolSize());
        def.shutdownNow();

        ThreadPoolExecutor timed = new ThreadPoolExecutor(4, 4, 1, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        timed.allowCoreThreadTimeOut(true);
        for (int i = 0; i < 4; i++) timed.execute(task(50, done));
        Thread.sleep(2500);
        System.out.printf("  allowCoreThreadTimeOut(true) poolSize=%d%n", timed.getPoolSize());
        timed.shutdownNow();

        System.out.println();
        System.out.println("=== keepAlive 只作用于超出 core 的线程（core=2 max=4）");
        ThreadPoolExecutor burst = new ThreadPoolExecutor(2, 4, 1, TimeUnit.SECONDS, new java.util.concurrent.SynchronousQueue<>());
        for (int i = 0; i < 4; i++) burst.execute(task(300, done));
        Thread.sleep(100);
        System.out.printf("  4 个任务在跑         poolSize=%d%n", burst.getPoolSize());
        Thread.sleep(2000);
        System.out.printf("  空闲 2s 后           poolSize=%d（回落到 core）%n", burst.getPoolSize());
        burst.shutdownNow();

        System.out.println();
        System.out.println("=== 预启动（提交任务前 poolSize 是否为 0）");
        ThreadPoolExecutor lazy = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        System.out.printf("  刚创建               poolSize=%d%n", lazy.getPoolSize());
        lazy.prestartAllCoreThreads();
        System.out.printf("  prestartAllCoreThreads poolSize=%d%n", lazy.getPoolSize());
        lazy.shutdownNow();

        System.out.println();
        System.out.println("=== shutdown vs shutdownNow（1 线程，队列里排 5 个 200ms 任务）");
        for (boolean now : new boolean[]{false, true}) {
            ThreadPoolExecutor p = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
            AtomicInteger d = new AtomicInteger();
            for (int i = 0; i < 5; i++) p.execute(task(200, d));
            Thread.sleep(50);
            if (now) p.shutdownNow(); else p.shutdown();
            p.awaitTermination(3, TimeUnit.SECONDS);
            System.out.printf("  %-12s 提交 5 个 -> 完成 %d 个，queue=%d%n",
                    now ? "shutdownNow" : "shutdown", d.get(), p.getQueue().size());
        }
    }
}
