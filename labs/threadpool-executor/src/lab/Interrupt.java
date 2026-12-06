package lab;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * shutdown 只中断空闲线程，shutdownNow 连正在跑的一起中断。
 * 依据：Worker 只在执行任务期间持锁，等队列时是解锁状态。
 */
public class Interrupt {

    public static void main(String[] args) throws Exception {
        System.out.println("=== 关闭时谁被中断（1 线程 + 1 个正在跑的长任务）");
        for (boolean now : new boolean[]{false, true}) {
            ThreadPoolExecutor p = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
            CountDownLatch started = new CountDownLatch(1);
            AtomicInteger interrupted = new AtomicInteger();
            p.execute(() -> {
                started.countDown();
                try { Thread.sleep(1500); }
                catch (InterruptedException e) { interrupted.incrementAndGet(); Thread.currentThread().interrupt(); }
            });
            started.await();
            Thread.sleep(100);
            if (now) p.shutdownNow(); else p.shutdown();
            p.awaitTermination(5, TimeUnit.SECONDS);
            System.out.printf("  %-12s 运行中任务被中断次数=%d，池已终止=%b%n",
                    now ? "shutdownNow" : "shutdown", interrupted.get(), p.isTerminated());
        }

        System.out.println();
        System.out.println("=== 空闲线程会被唤醒（4 线程全空闲，shutdown 后多久终止）");
        ThreadPoolExecutor p = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        for (int i = 0; i < 4; i++) p.execute(() -> { });
        Thread.sleep(200);
        long t0 = System.nanoTime();
        p.shutdown();
        p.awaitTermination(5, TimeUnit.SECONDS);
        System.out.printf("  4 个空闲线程 shutdown -> 终止耗时 %dms（全部阻塞在 workQueue.take()）%n",
                (System.nanoTime() - t0) / 1_000_000);
    }
}
