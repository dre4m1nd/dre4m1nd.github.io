package lab;

import java.lang.reflect.Field;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 反射读 ThreadPoolExecutor.ctl，看一个 int 里的 runState 与 workerCount。
 * 需要 --add-opens java.base/java.util.concurrent=ALL-UNNAMED。
 */
public class Ctl {

    static final int COUNT_BITS = Integer.SIZE - 3;
    static final int COUNT_MASK = (1 << COUNT_BITS) - 1;
    static final int RUNNING = -1 << COUNT_BITS;
    static final int SHUTDOWN = 0;
    static final int STOP = 1 << COUNT_BITS;
    static final int TIDYING = 2 << COUNT_BITS;
    static final int TERMINATED = 3 << COUNT_BITS;

    static int ctl(ThreadPoolExecutor p) throws Exception {
        Field f = ThreadPoolExecutor.class.getDeclaredField("ctl");
        f.setAccessible(true);
        return ((AtomicInteger) f.get(p)).get();
    }

    static String stateName(int c) {
        if (c < SHUTDOWN) return "RUNNING";
        if (c < STOP) return "SHUTDOWN";
        if (c < TIDYING) return "STOP";
        if (c < TERMINATED) return "TIDYING";
        return "TERMINATED";
    }

    static String dump(String label, ThreadPoolExecutor p) throws Exception {
        int c = ctl(p);
        int rs = c & ~COUNT_MASK;
        int wc = c & COUNT_MASK;
        return String.format("  %-12s ctl=%-12d runState=%s(%d) workerCount=%d", label, c, stateName(c), rs >>> COUNT_BITS, wc);
    }

    public static void main(String[] args) throws Exception {
        System.out.println("=== ctl：一个 int 装两种字段（COUNT_BITS=" + COUNT_BITS + "）");
        System.out.println("  RUNNING=" + RUNNING + " SHUTDOWN=" + SHUTDOWN + " STOP=" + STOP
                + " TIDYING=" + TIDYING + " TERMINATED=" + TERMINATED);

        ThreadPoolExecutor p = new ThreadPoolExecutor(2, 4, 60, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        System.out.println(dump("新建", p));

        for (int i = 0; i < 2; i++) {
            p.execute(() -> {
                try { Thread.sleep(500); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            });
        }
        Thread.sleep(100);
        System.out.println(dump("2 个在跑", p));

        p.shutdown();
        System.out.println(dump("shutdown", p));
        Thread.sleep(700);
        System.out.println(dump("任务结束", p));
        p.awaitTermination(2, TimeUnit.SECONDS);
        System.out.println(dump("terminated", p));

        ThreadPoolExecutor q = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
        q.execute(() -> { try { Thread.sleep(300); } catch (InterruptedException e) { } });
        Thread.sleep(50);
        q.shutdownNow();
        System.out.println(dump("shutdownNow", q));
    }
}
