package lab;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 准入顺序：core -> 队列 -> max。队列类型直接决定 maxPoolSize 有没有用。
 */
public class Admission {

    static void probe(String name, BlockingQueue<Runnable> queue, int core, int max) throws Exception {
        AtomicInteger rejected = new AtomicInteger();
        ThreadPoolExecutor p = new ThreadPoolExecutor(core, max, 60, TimeUnit.SECONDS, queue,
                (r, e) -> { rejected.incrementAndGet(); throw new RejectedExecutionException(); });
        int accepted = 0;
        for (int i = 0; i < 100; i++) {
            try {
                p.execute(() -> { try { Thread.sleep(300); } catch (InterruptedException e) { } });
                accepted++;
            } catch (RejectedExecutionException ignored) { }
        }
        Thread.sleep(150);
        System.out.printf("  %-24s core=%d max=%d -> poolSize=%-2d queue=%-3d accepted=%-3d rejected=%d%n",
                name, core, max, p.getPoolSize(), p.getQueue().size(), accepted, rejected.get());
        p.shutdownNow();
        p.awaitTermination(2, TimeUnit.SECONDS);
    }

    static long runBatch(String label, BlockingQueue<Runnable> queue, int core, int max, int tasks, long sleepMs) throws Exception {
        // CallerRuns：队列满时由提交线程自己跑，保证 100 个任务一个不丢，只量总耗时
        ThreadPoolExecutor p = new ThreadPoolExecutor(core, max, 60, TimeUnit.SECONDS, queue,
                new ThreadPoolExecutor.CallerRunsPolicy());
        CountDownLatch latch = new CountDownLatch(tasks);
        long t0 = System.nanoTime();
        for (int i = 0; i < tasks; i++) {
            try {
                p.execute(() -> { try { Thread.sleep(sleepMs); } catch (InterruptedException e) { } finally { latch.countDown(); } });
            } catch (RejectedExecutionException e) { latch.countDown(); }
        }
        latch.await();
        long ms = (System.nanoTime() - t0) / 1_000_000;
        int pool = p.getPoolSize();
        p.shutdown();
        p.awaitTermination(2, TimeUnit.SECONDS);
        System.out.printf("  %-22s core=%d max=%d -> %dms（峰值线程 %d）%n", label, core, max, ms, pool);
        return ms;
    }

    public static void main(String[] args) throws Exception {
        System.out.println("=== 准入顺序：core -> 队列 -> max（提交 100 个 300ms 任务）");
        probe("LinkedBlockingQueue 无界", new LinkedBlockingQueue<>(), 2, 10);
        probe("ArrayBlockingQueue(10)", new ArrayBlockingQueue<>(10), 2, 10);
        probe("SynchronousQueue", new SynchronousQueue<>(), 2, 10);
        probe("LinkedBlockingQueue 无界", new LinkedBlockingQueue<>(), 4, 4);

        System.out.println();
        System.out.println("=== 同一个 maxPoolSize=10，队列容量决定实际线程数（100 个 100ms 任务，理论 1000ms）");
        runBatch("无界队列", new LinkedBlockingQueue<>(), 2, 10, 100, 100);
        runBatch("ArrayBlockingQueue(8)", new ArrayBlockingQueue<>(8), 2, 10, 100, 100);

        System.out.println();
        System.out.println("=== Executors 的两个工厂（提交 1000 个 1s 任务）");
        ThreadPoolExecutor cached = (ThreadPoolExecutor) java.util.concurrent.Executors.newCachedThreadPool();
        for (int i = 0; i < 1000; i++) cached.execute(() -> { try { Thread.sleep(1000); } catch (InterruptedException e) { } });
        Thread.sleep(200);
        System.out.printf("  newCachedThreadPool  poolSize=%-4d queue=%-3d core=%d keepAlive=%ds%n",
                cached.getPoolSize(), cached.getQueue().size(), cached.getCorePoolSize(),
                cached.getKeepAliveTime(TimeUnit.SECONDS));
        cached.shutdownNow();

        ThreadPoolExecutor fixed = (ThreadPoolExecutor) java.util.concurrent.Executors.newFixedThreadPool(4);
        for (int i = 0; i < 1000; i++) fixed.execute(() -> { try { Thread.sleep(1000); } catch (InterruptedException e) { } });
        Thread.sleep(200);
        System.out.printf("  newFixedThreadPool(4) poolSize=%-4d queue=%-3d core=max=%d%n",
                fixed.getPoolSize(), fixed.getQueue().size(), fixed.getMaximumPoolSize());
        fixed.shutdownNow();
    }
}
