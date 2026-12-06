package lab;

import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * execute 与 submit 的异常去向；以及无界队列造成的排队尾巴。
 */
public class Errors {

    public static void main(String[] args) throws Exception {
        System.out.println("=== 任务抛异常：execute 进 UncaughtExceptionHandler，submit 只进 Future");
        AtomicInteger uncaught = new AtomicInteger();
        ThreadFactory tf = r -> {
            Thread t = new Thread(r);
            t.setUncaughtExceptionHandler((th, e) -> {
                uncaught.incrementAndGet();
                System.out.println("  UncaughtExceptionHandler 收到: " + e);
            });
            return t;
        };
        ThreadPoolExecutor p = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>(), tf);
        p.execute(() -> { throw new IllegalStateException("execute 抛的"); });
        Future<?> f = p.submit(() -> { throw new IllegalStateException("submit 抛的"); });
        Thread.sleep(300);
        System.out.printf("  handler 被调用 %d 次；submit 的 Future.isDone=%b%n", uncaught.get(), f.isDone());
        try { f.get(); } catch (ExecutionException e) { System.out.println("  只有 f.get() 才拿得到: " + e.getCause()); }
        p.shutdown();

        System.out.println();
        System.out.println("=== 排队尾巴（2 线程，40 个 100ms 任务，无界队列）");
        ThreadPoolExecutor q = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        long t0 = System.nanoTime();
        Future<?>[] fs = new Future<?>[40];
        for (int i = 0; i < 40; i++) {
            fs[i] = q.submit(() -> { try { Thread.sleep(100); } catch (InterruptedException e) { } });
        }
        long[] at = new long[40];
        for (int i = 0; i < 40; i++) { fs[i].get(); at[i] = (System.nanoTime() - t0) / 1_000_000; }
        System.out.printf("  第 1 个完成于 %dms，第 3 个 %dms，第 40 个 %dms（理论 2000ms）%n", at[0], at[2], at[39]);
        q.shutdown();
    }
}
