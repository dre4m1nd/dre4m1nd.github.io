import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.Condition;
import java.util.concurrent.locks.ReentrantLock;

// AQS / ReentrantLock 实测：公平性、超时、中断、Condition、可重入
// 运行：java AqsLab.java [fairness|timeout|interrupt|condition|reentrancy|all]
public class AqsLab {

    static final int THREADS = 8;
    static long counter;
    static volatile double sink;

    public static void main(String[] args) throws Exception {
        System.out.println("java=" + System.getProperty("java.version")
                + " vm=" + System.getProperty("java.vm.name")
                + " cores=" + Runtime.getRuntime().availableProcessors());
        String mode = args.length > 0 ? args[0] : "all";
        switch (mode) {
            case "fairness" -> fairness();
            case "timeout" -> timeout();
            case "interrupt" -> interrupt();
            case "condition" -> condition();
            case "reentrancy" -> reentrancy();
            default -> {
                fairness();
                timeout();
                interrupt();
                condition();
                reentrancy();
            }
        }
    }

    // ── 公平 vs 非公平 ────────────────────────────────────────────────
    static void fairness() throws Exception {
        System.out.println("\n== fairness: 8 threads, nonfair 2,000,000 vs fair 200,000 increments ==");
        long headlineNonfair = 0;
        long headlineFair = 0;
        for (boolean fair : new boolean[] {false, true}) {
            ReentrantLock lock = new ReentrantLock(fair);
            // 公平锁每次交接都要 park/unpark，规模降到 1/10，否则单轮实验要几分钟
            int perThread = fair ? 200_000 : 2_000_000;
            int warmup = fair ? 20_000 : 200_000;
            counter = 0;
            runIncrements(lock, THREADS, warmup);
            long ops = (long) THREADS * perThread;
            for (int round = 1; round <= 2; round++) {
                counter = 0;
                long ms = runIncrements(lock, THREADS, perThread);
                System.out.printf("fair=%-5s round=%d time=%dms counter=%d ops/s=%,.0f%n",
                        fair, round, ms, counter, ops * 1000.0 / Math.max(1, ms));
                if (round == 2) {
                    if (fair) {
                        headlineFair = ms;
                    } else {
                        headlineNonfair = ms;
                    }
                }
            }
        }
        double nonfairOps = (double) THREADS * 2_000_000 / headlineNonfair * 1000;
        double fairOps = (double) THREADS * 200_000 / headlineFair * 1000;
        System.out.printf("headline: nonfair=%dms (%,.0f ops/s) fair=%dms (%,.0f ops/s) throughput ratio=%.0fx%n",
                headlineNonfair, nonfairOps, headlineFair, fairOps, nonfairOps / fairOps);

        System.out.println("\n== long critical section: " + THREADS
                + " threads x 200 iters x 100,000 sqrt ==");
        long nonfairLong = 0;
        long fairLong = 0;
        for (boolean fair : new boolean[] {false, true}) {
            ReentrantLock lock = new ReentrantLock(fair);
            long ms = runLongCritical(lock, THREADS, 200, 100_000);
            System.out.printf("fair=%-5s time=%dms%n", fair, ms);
            if (fair) {
                fairLong = ms;
            } else {
                nonfairLong = ms;
            }
        }
        System.out.printf("headline long critical: nonfair=%dms fair=%dms gap=%.1f%%%n",
                nonfairLong, fairLong, (fairLong - nonfairLong) * 100.0 / nonfairLong);
    }

    static long runIncrements(ReentrantLock lock, int threads, int perThread) throws Exception {
        CountDownLatch start = new CountDownLatch(1);
        Thread[] ts = new Thread[threads];
        for (int i = 0; i < threads; i++) {
            ts[i] = new Thread(() -> {
                try {
                    start.await();
                } catch (InterruptedException e) {
                    throw new RuntimeException(e);
                }
                for (int k = 0; k < perThread; k++) {
                    lock.lock();
                    try {
                        counter++;
                    } finally {
                        lock.unlock();
                    }
                }
            });
            ts[i].start();
        }
        long t0 = System.nanoTime();
        start.countDown();
        for (Thread t : ts) {
            t.join();
        }
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
    }

    static long runLongCritical(ReentrantLock lock, int threads, int iters, int sqrtLoops)
            throws Exception {
        CountDownLatch start = new CountDownLatch(1);
        Thread[] ts = new Thread[threads];
        for (int i = 0; i < threads; i++) {
            ts[i] = new Thread(() -> {
                try {
                    start.await();
                } catch (InterruptedException e) {
                    throw new RuntimeException(e);
                }
                for (int k = 0; k < iters; k++) {
                    lock.lock();
                    try {
                        double x = 0;
                        for (int j = 0; j < sqrtLoops; j++) {
                            x += Math.sqrt(j);
                        }
                        sink = x;
                    } finally {
                        lock.unlock();
                    }
                }
            });
            ts[i].start();
        }
        long t0 = System.nanoTime();
        start.countDown();
        for (Thread t : ts) {
            t.join();
        }
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
    }

    // ── tryLock 超时 ─────────────────────────────────────────────────
    static void timeout() throws Exception {
        System.out.println("\n== tryLock(timeout) ==");
        ReentrantLock lock = new ReentrantLock();
        CountDownLatch held = new CountDownLatch(1);
        Thread holder = new Thread(() -> {
            lock.lock();
            try {
                held.countDown();
                Thread.sleep(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                lock.unlock();
            }
        });
        holder.start();
        held.await();

        long t0 = System.nanoTime();
        boolean immediate = lock.tryLock();
        long immediateMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        System.out.printf("tryLock() immediately: ok=%s elapsed=%dms%n", immediate, immediateMs);

        t0 = System.nanoTime();
        boolean got = lock.tryLock(500, TimeUnit.MILLISECONDS);
        long waited = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        System.out.printf("tryLock(500ms) while held: ok=%s elapsed=%dms%n", got, waited);
        if (got) {
            lock.unlock();
        }

        holder.join();
        boolean afterRelease = lock.tryLock();
        System.out.printf("tryLock() after release: ok=%s%n", afterRelease);
        if (afterRelease) {
            lock.unlock();
        }
    }

    // ── 中断：ReentrantLock vs synchronized ──────────────────────────
    static void interrupt() throws Exception {
        System.out.println("\n== interrupt ==");
        ReentrantLock lock = new ReentrantLock();
        CountDownLatch held = new CountDownLatch(1);
        Thread holder = new Thread(() -> {
            lock.lock();
            try {
                held.countDown();
                Thread.sleep(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                lock.unlock();
            }
        });
        holder.start();
        held.await();

        Thread waiter = new Thread(() -> {
            long t0 = System.nanoTime();
            try {
                lock.lockInterruptibly();
                long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
                System.out.printf("lockInterruptibly acquired after %dms (interrupt ignored?)%n", ms);
                lock.unlock();
            } catch (InterruptedException e) {
                long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
                System.out.printf("lockInterruptibly threw InterruptedException after %dms%n", ms);
            }
        });
        waiter.start();
        Thread.sleep(200);
        long interruptAt = System.nanoTime();
        waiter.interrupt();
        waiter.join(3000);
        System.out.printf("interrupt delivered, waiter alive=%s%n", waiter.isAlive());
        holder.join();

        Object monitor = new Object();
        Thread syncHolder = new Thread(() -> {
            synchronized (monitor) {
                try {
                    Thread.sleep(1500);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        });
        syncHolder.start();
        Thread.sleep(100);
        final long[] blockedAt = {0};
        Thread syncWaiter = new Thread(() -> {
            blockedAt[0] = System.nanoTime();
            synchronized (monitor) {
                long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - blockedAt[0]);
                System.out.printf("synchronized entered after %dms (interrupt flag=%s)%n",
                        ms, Thread.currentThread().isInterrupted());
            }
        });
        syncWaiter.start();
        long spinUntil = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
        while (syncWaiter.getState() != Thread.State.BLOCKED && System.nanoTime() < spinUntil) {
            Thread.sleep(5);
        }
        long syncInterruptAt = System.nanoTime();
        syncWaiter.interrupt();
        syncWaiter.join(3000);
        syncHolder.join();
        System.out.printf("synchronized block released %dms after interrupt request%n",
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - syncInterruptAt));
    }

    // ── Condition 精确唤醒 ──────────────────────────────────────────
    static void condition() throws Exception {
        System.out.println("\n== Condition signal vs signalAll ==");
        ReentrantLock lock = new ReentrantLock();
        Condition cond = lock.newCondition();
        AtomicInteger awake = new AtomicInteger();
        Thread[] consumers = new Thread[3];
        for (int i = 0; i < consumers.length; i++) {
            consumers[i] = new Thread(() -> {
                lock.lock();
                try {
                    cond.await();
                    awake.incrementAndGet();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } finally {
                    lock.unlock();
                }
            });
            consumers[i].start();
        }
        Thread.sleep(300);
        lock.lock();
        try {
            System.out.println("waiters on condition=" + lock.getWaitQueueLength(cond));
        } finally {
            lock.unlock();
        }

        lock.lock();
        try {
            cond.signal();
        } finally {
            lock.unlock();
        }
        Thread.sleep(300);
        System.out.println("after signal(): awake=" + awake.get());

        lock.lock();
        try {
            cond.signalAll();
        } finally {
            lock.unlock();
        }
        for (Thread t : consumers) {
            t.join(2000);
        }
        System.out.println("after signalAll(): awake=" + awake.get());
    }

    // ── 可重入与 holdCount ──────────────────────────────────────────
    static void reentrancy() throws Exception {
        System.out.println("\n== reentrancy ==");
        ReentrantLock lock = new ReentrantLock();
        lock.lock();
        lock.lock();
        System.out.printf("after 2x lock(): holdCount=%d isLocked=%s%n",
                lock.getHoldCount(), lock.isLocked());

        Thread waiter = new Thread(() -> {
            lock.lock();
            try {
                System.out.println("waiter acquired");
            } finally {
                lock.unlock();
            }
        });
        waiter.start();
        Thread.sleep(200);
        System.out.printf("queueLength=%d hasQueuedThread(waiter)=%s%n",
                lock.getQueueLength(), lock.hasQueuedThread(waiter));

        lock.unlock();
        System.out.printf("after 1x unlock(): holdCount=%d isLocked=%s%n",
                lock.getHoldCount(), lock.isLocked());
        lock.unlock();
        System.out.printf("after 2x unlock(): holdCount=%d isLocked=%s%n",
                lock.getHoldCount(), lock.isLocked());
        waiter.join(2000);

        try {
            lock.unlock();
            System.out.println("unlock without lock: no exception (unexpected)");
        } catch (IllegalMonitorStateException e) {
            System.out.println("unlock without lock: IllegalMonitorStateException");
        }
    }
}
