package lab;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.RejectedExecutionHandler;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 四种拒绝策略：谁丢任务、谁阻塞提交线程、谁把队列里的旧任务挤掉。
 * 池：1 线程 + 容量 2 的队列，连提 6 个 100ms 任务。
 */
public class Rejection {

    public static void main(String[] args) throws Exception {
        System.out.println("=== 四种拒绝策略（core=max=1，ArrayBlockingQueue(2)，提交 6 个 100ms 任务）");
        String[] names = {"AbortPolicy", "CallerRunsPolicy", "DiscardPolicy", "DiscardOldestPolicy"};
        for (int k = 0; k < 4; k++) {
            AtomicInteger done = new AtomicInteger();
            AtomicInteger rejected = new AtomicInteger();
            RejectedExecutionHandler h = switch (k) {
                case 0 -> (r, e) -> { rejected.incrementAndGet(); throw new RejectedExecutionException(); };
                case 1 -> new ThreadPoolExecutor.CallerRunsPolicy();
                case 2 -> (r, e) -> rejected.incrementAndGet();
                default -> (r, e) -> { rejected.incrementAndGet(); e.getQueue().poll(); e.execute(r); };
            };
            ThreadPoolExecutor p = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(2), h);
            long t0 = System.nanoTime();
            int accepted = 0;
            for (int i = 0; i < 6; i++) {
                try { p.execute(() -> { try { Thread.sleep(100); } catch (InterruptedException e) { } done.incrementAndGet(); }); accepted++; }
                catch (RejectedExecutionException ignored) { }
            }
            long submitMs = (System.nanoTime() - t0) / 1_000_000;
            p.shutdown();
            p.awaitTermination(5, TimeUnit.SECONDS);
            System.out.printf("  %-20s accepted=%d rejected=%d 完成=%d 提交阶段=%dms%n",
                    names[k], accepted, rejected.get(), done.get(), submitMs);
        }
    }
}
