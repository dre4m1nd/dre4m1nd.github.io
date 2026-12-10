import java.util.concurrent.BrokenBarrierException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Phaser;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

// JUC 四件套实测：CountDownLatch、CyclicBarrier、Semaphore、Phaser
// 运行：java JucToolsLab.java [latch|barrier|semaphore|phaser|all]
public class JucToolsLab {

    public static void main(String[] args) throws Exception {
        System.out.println("java=" + System.getProperty("java.version")
                + " vm=" + System.getProperty("java.vm.name")
                + " cores=" + Runtime.getRuntime().availableProcessors());
        String mode = args.length > 0 ? args[0] : "all";
        switch (mode) {
            case "latch" -> latch();
            case "barrier" -> barrier();
            case "semaphore" -> semaphore();
            case "phaser" -> phaser();
            default -> {
                latch();
                barrier();
                semaphore();
                phaser();
            }
        }
    }

    // ── CountDownLatch：一次性门闩 ──────────────────────────────────
    static void latch() throws Exception {
        System.out.println("\n== CountDownLatch: 8 个线程同时起跑 ==");
        int workers = 8;
        CountDownLatch ready = new CountDownLatch(workers);
        CountDownLatch start = new CountDownLatch(1);
        CountDownLatch done = new CountDownLatch(workers);
        AtomicLong releaseAt = new AtomicLong();
        long[] offsets = new long[workers];
        Thread[] threads = new Thread[workers];

        for (int i = 0; i < workers; i++) {
            final int id = i;
            threads[i] = new Thread(() -> {
                try {
                    ready.countDown();
                    start.await();
                    offsets[id] = TimeUnit.NANOSECONDS.toMicros(
                            System.nanoTime() - releaseAt.get());
                    Thread.sleep(100);
                    done.countDown();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }, "worker-" + i);
            threads[i].start();
        }

        ready.await();
        long t0 = System.nanoTime();
        releaseAt.set(t0);
        start.countDown();
        done.await();
        long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);

        long min = Long.MAX_VALUE;
        long max = Long.MIN_VALUE;
        for (long offset : offsets) {
            min = Math.min(min, offset);
            max = Math.max(max, offset);
        }
        System.out.printf("release -> all done: %dms%n", elapsed);
        System.out.printf("thread start offset: min=%dus max=%dus spread=%dus%n",
                min, max, max - min);
        System.out.printf("start count after release=%d%n", start.getCount());

        System.out.println("-- await(timeout) --");
        CountDownLatch one = new CountDownLatch(1);
        long t1 = System.nanoTime();
        boolean ok = one.await(100, TimeUnit.MILLISECONDS);
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t1);
        System.out.printf("await(100ms) with count=1: ok=%s elapsed=%dms%n", ok, waited);

        one.countDown();
        System.out.printf("after countDown: await(1s)=%s count=%d%n",
                one.await(1, TimeUnit.SECONDS), one.getCount());

        // 已经是 0 时再 countDown，不会变成负数
        one.countDown();
        System.out.printf("countDown at zero: count=%d%n", one.getCount());
    }

    // ── CyclicBarrier：可重用的屏障 ─────────────────────────────────
    static void barrier() throws Exception {
        System.out.println("\n== CyclicBarrier: 3 个线程跑 3 轮 ==");
        int parties = 3;
        int rounds = 3;
        AtomicInteger barrierRuns = new AtomicInteger();
        CyclicBarrier barrier = new CyclicBarrier(parties, () -> {
            int run = barrierRuns.incrementAndGet();
            System.out.printf("barrier action run=%d thread=%s%n",
                    run, Thread.currentThread().getName());
        });

        Thread[] threads = new Thread[parties];
        for (int i = 0; i < parties; i++) {
            final int id = i;
            threads[i] = new Thread(() -> {
                try {
                    for (int round = 1; round <= rounds; round++) {
                        System.out.printf("worker-%d waiting round %d%n", id, round);
                        int index = barrier.await();
                        System.out.printf("worker-%d passed round %d index=%d%n",
                                id, round, index);
                        Thread.sleep(30);
                    }
                } catch (InterruptedException | BrokenBarrierException e) {
                    Thread.currentThread().interrupt();
                }
            }, "worker-" + i);
            threads[i].start();
        }
        for (Thread t : threads) {
            t.join();
        }
        System.out.printf("barrier runs=%d parties=%d broken=%s%n",
                barrierRuns.get(), barrier.getParties(), barrier.isBroken());

        System.out.println("-- 超时会打破屏障 --");
        CyclicBarrier broken = new CyclicBarrier(2);
        try {
            broken.await(100, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            System.out.println("first await timed out, barrier is now broken");
        }
        try {
            broken.await();
        } catch (BrokenBarrierException e) {
            System.out.printf("second await threw BrokenBarrierException, broken=%s%n",
                    broken.isBroken());
        }
    }

    // ── Semaphore：许可与限流 ───────────────────────────────────────
    static void semaphore() throws Exception {
        System.out.println("\n== Semaphore: 2 个许可，8 个任务 ==");
        Semaphore semaphore = new Semaphore(2);
        AtomicInteger active = new AtomicInteger();
        AtomicInteger maxActive = new AtomicInteger();
        int tasks = 8;
        Thread[] threads = new Thread[tasks];
        long t0 = System.nanoTime();

        for (int i = 0; i < tasks; i++) {
            final int id = i;
            threads[i] = new Thread(() -> {
                try {
                    semaphore.acquire();
                    int now = active.incrementAndGet();
                    maxActive.accumulateAndGet(now, Math::max);
                    System.out.printf("task-%d acquired%n", id);
                    Thread.sleep(200);
                    active.decrementAndGet();
                    semaphore.release();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }, "task-" + i);
            threads[i].start();
        }
        for (Thread t : threads) {
            t.join();
        }
        long elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        System.out.printf("8 tasks finished in %dms, maxActive=%d, permits=%d%n",
                elapsed, maxActive.get(), semaphore.availablePermits());

        System.out.println("-- tryAcquire(timeout) --");
        Semaphore one = new Semaphore(1, true);
        one.acquire();
        long t1 = System.nanoTime();
        boolean ok = one.tryAcquire(100, TimeUnit.MILLISECONDS);
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t1);
        System.out.printf("tryAcquire(100ms) with 0 permits: ok=%s elapsed=%dms%n", ok, waited);
        one.release();
        System.out.printf("after release: tryAcquire=%s%n", one.tryAcquire());

        System.out.println("-- release 多于 acquire --");
        Semaphore over = new Semaphore(2);
        over.release(5);
        System.out.printf("new Semaphore(2); release(5) -> permits=%d%n",
                over.availablePermits());
    }

    // ── Phaser：分阶段同步 ──────────────────────────────────────────
    static void phaser() throws Exception {
        System.out.println("\n== Phaser: 3 个线程，3 个阶段 ==");
        Phaser phaser = new Phaser(3) {
            @Override
            protected boolean onAdvance(int phase, int registeredParties) {
                System.out.printf("onAdvance phase=%d registered=%d%n",
                        phase, registeredParties);
                // 第 3 个阶段（phase=2）结束后终止
                return phase >= 2;
            }
        };

        Thread[] threads = new Thread[3];
        for (int i = 0; i < 3; i++) {
            final int id = i;
            threads[i] = new Thread(() -> {
                try {
                    for (int round = 0; round < 3; round++) {
                        System.out.printf("worker-%d phase %d ready%n", id, round);
                        Thread.sleep(40);
                        int result = phaser.arriveAndAwaitAdvance();
                        System.out.printf("worker-%d returned phase=%d%n", id, result);
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }, "worker-" + i);
            threads[i].start();
        }
        for (Thread t : threads) {
            t.join();
        }
        System.out.printf("terminated=%s registered=%d%n",
                phaser.isTerminated(), phaser.getRegisteredParties());

        System.out.println("-- arriveAndDeregister --");
        Phaser dynamic = new Phaser(2);
        Thread leaving = new Thread(() -> {
            int phase = dynamic.arriveAndDeregister();
            System.out.printf("deregister returned phase=%d registered=%d%n",
                    phase, dynamic.getRegisteredParties());
        });
        leaving.start();
        int phase = dynamic.arriveAndAwaitAdvance();
        leaving.join();
        System.out.printf("main advanced to phase=%d registered=%d%n",
                phase, dynamic.getRegisteredParties());
    }
}
