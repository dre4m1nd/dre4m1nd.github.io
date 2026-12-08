import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.PriorityBlockingQueue;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.TimeUnit;

// 四种阻塞队列实测：吞吐、公平锁、直接交接延迟、优先级顺序
// 运行：java BlockingQueuesLab.java [throughput|fair|handoff|priority|all]
public class BlockingQueuesLab {

    static final int N = 5_000_000;
    static final int WARMUP = 500_000;

    public static void main(String[] args) throws Exception {
        System.out.println("java=" + System.getProperty("java.version")
                + " vm=" + System.getProperty("java.vm.name")
                + " cores=" + Runtime.getRuntime().availableProcessors());
        String mode = args.length > 0 ? args[0] : "all";
        switch (mode) {
            case "throughput" -> throughput();
            case "fair" -> fair();
            case "handoff" -> handoff();
            case "priority" -> priority();
            default -> {
                throughput();
                fair();
                handoff();
                priority();
            }
        }
    }

    // ── 吞吐：1P1C 与 4P4C ──────────────────────────────────────────
    static void throughput() throws Exception {
        System.out.println("\n== throughput: " + N + " items ==");
        int[][] configs = {{1, 1}, {4, 4}};
        for (int[] cfg : configs) {
            int producers = cfg[0];
            int consumers = cfg[1];
            System.out.println("-- P=" + producers + " C=" + consumers + " --");
            // 预热：每种队列先跑 50 万条，避免首轮类加载/编译混进测量
            run("ArrayBlockingQueue(1024)", new ArrayBlockingQueue<>(1024), producers, consumers, WARMUP);
            run("ArrayBlockingQueue(1024)", new ArrayBlockingQueue<>(1024), producers, consumers, N);
            run("LinkedBlockingQueue(1024)", new LinkedBlockingQueue<>(1024), producers, consumers, WARMUP);
            run("LinkedBlockingQueue(1024)", new LinkedBlockingQueue<>(1024), producers, consumers, N);
            run("SynchronousQueue", new SynchronousQueue<>(), producers, consumers, WARMUP);
            run("SynchronousQueue", new SynchronousQueue<>(), producers, consumers, N);
            run("PriorityBlockingQueue(1024)", new PriorityBlockingQueue<>(1024), producers, consumers, WARMUP);
            run("PriorityBlockingQueue(1024)", new PriorityBlockingQueue<>(1024), producers, consumers, N);
        }
    }

    static void run(String name, BlockingQueue<Integer> queue, int producers, int consumers, int total)
            throws Exception {
        int perProducer = total / producers;
        int perConsumer = total / consumers;
        CountDownLatch start = new CountDownLatch(1);
        List<Thread> threads = new ArrayList<>();

        for (int i = 0; i < producers; i++) {
            Thread t = new Thread(() -> {
                try {
                    start.await();
                    for (int k = 0; k < perProducer; k++) {
                        queue.put(k);
                    }
                } catch (InterruptedException e) {
                    throw new RuntimeException(e);
                }
            });
            threads.add(t);
        }
        for (int i = 0; i < consumers; i++) {
            Thread t = new Thread(() -> {
                try {
                    start.await();
                    for (int k = 0; k < perConsumer; k++) {
                        Integer v = queue.take();
                        if (v == null) {
                            throw new IllegalStateException("null element");
                        }
                    }
                } catch (InterruptedException e) {
                    throw new RuntimeException(e);
                }
            });
            threads.add(t);
        }

        Collections.shuffle(threads, new Random(42));
        for (Thread t : threads) {
            t.start();
        }
        long t0 = System.nanoTime();
        start.countDown();
        for (Thread t : threads) {
            t.join();
        }
        long ms = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - t0);
        System.out.printf("%-32s P=%d C=%d items=%,d time=%5dms ops/s=%,.0f%n",
                name, producers, consumers, total, ms, total * 1000.0 / Math.max(1, ms));
    }

    // ── ArrayBlockingQueue 公平锁 ───────────────────────────────────
    static void fair() throws Exception {
        System.out.println("\n== ArrayBlockingQueue fair vs nonfair (4P4C) ==");
        // 公平锁每次交接都要 park/unpark，WSL 上约 40µs 一次，规模降到 1/20
        run("fair=false", new ArrayBlockingQueue<>(1024, false), 4, 4, 200_000);
        run("fair=false", new ArrayBlockingQueue<>(1024, false), 4, 4, 2_000_000);
        run("fair=true", new ArrayBlockingQueue<>(1024, true), 4, 4, 10_000);
        run("fair=true", new ArrayBlockingQueue<>(1024, true), 4, 4, 100_000);
    }

    // ── 直接交接延迟：SynchronousQueue vs ArrayBlockingQueue(1) ────
    static void handoff() throws Exception {
        System.out.println("\n== handoff latency: 200,000 round trips ==");
        measureHandoff("SynchronousQueue", new SynchronousQueue<>());
    }

    static void measureHandoff(String name, BlockingQueue<Integer> queue) throws Exception {
        int iterations = 200_000;
        // 预热
        handoffRound(queue, 20_000);
        long t0 = System.nanoTime();
        handoffRound(queue, iterations);
        long ns = System.nanoTime() - t0;
        System.out.printf("%-24s round-trips=%,d total=%dms per-rt=%,.1fns%n",
                name, iterations, TimeUnit.NANOSECONDS.toMillis(ns), ns / (double) iterations);
    }

    static void handoffRound(BlockingQueue<Integer> queue, int iterations) throws Exception {
        Thread peer = new Thread(() -> {
            try {
                for (int i = 0; i < iterations; i++) {
                    Integer v = queue.take();
                    queue.put(v);
                }
            } catch (InterruptedException e) {
                throw new RuntimeException(e);
            }
        });
        peer.start();
        for (int i = 0; i < iterations; i++) {
            queue.put(i);
            queue.take();
        }
        peer.join();
    }

    // ── PriorityBlockingQueue 顺序与无界 ───────────────────────────
    static void priority() throws Exception {
        System.out.println("\n== PriorityBlockingQueue ordering ==");
        PriorityBlockingQueue<Integer> queue = new PriorityBlockingQueue<>(1024);
        Random random = new Random(7);
        int count = 200_000;
        for (int i = 0; i < count; i++) {
            queue.put(random.nextInt(1_000_000));
        }
        int previous = Integer.MIN_VALUE;
        boolean sorted = true;
        for (int i = 0; i < count; i++) {
            int current = queue.take();
            if (current < previous) {
                sorted = false;
            }
            previous = current;
        }
        System.out.printf("put %,d random ints, take sorted=%s, remaining=%d%n",
                count, sorted, queue.size());

        // 无界：put 不阻塞。这里用一个不会被消费的队列验证 put 可以一直成功。
        PriorityBlockingQueue<Integer> unbounded = new PriorityBlockingQueue<>(1);
        for (int i = 0; i < 100_000; i++) {
            unbounded.put(i);
        }
        System.out.printf("capacity=1 queue accepted 100,000 puts without blocking: size=%d%n",
                unbounded.size());
    }
}
