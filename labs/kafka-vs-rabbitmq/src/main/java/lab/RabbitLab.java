package lab;

import com.rabbitmq.client.*;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/**
 * 作用：RabbitMQ 侧对照实验，和 KafkaLab 跑同一套负载，用来量「删除语义 vs 保留语义」的差别。
 * 容器：rabbit-seckill（5674 端口），vhost /，guest/guest。
 * 用法：java -cp out;<deps> lab.RabbitLab <实验名>
 *   1 retention  —— 消费完队列归零（消息被删）
 *   2 fanout     —— 3 个队列 3 个 binding：存 3 份
 *   3 throughput —— 10 万条 1KB：吞吐（逐条 / 批量 confirm）
 *   4 order      —— 多消费者下同一用户的事件乱序
 */
public class RabbitLab {

    static final String HOST = "127.0.0.1";
    static final int PORT = 5674;
    static final String USER = "guest";
    static final String PASS = "guest";

    public static void main(String[] args) throws Exception {
        String which = args.length > 0 ? args[0] : "1";
        switch (which) {
            case "retention" -> retention();
            case "fanout" -> fanout();
            case "throughput" -> throughput();
            case "order" -> order();
            default -> System.out.println("未知实验: " + which);
        }
    }

    static Connection conn() throws Exception {
        ConnectionFactory f = new ConnectionFactory();
        f.setHost(HOST);
        f.setPort(PORT);
        f.setUsername(USER);
        f.setPassword(PASS);
        return f.newConnection();
    }

    /** 队列里当前消息数（含未 ack 的） */
    static int depth(Channel ch, String queue) throws Exception {
        com.rabbitmq.client.AMQP.Queue.DeclareOk ok = ch.queueDeclarePassive(queue);
        return ok.getMessageCount();
    }

    // ── 实验 1：消费完消息被删 ──

    static void retention() throws Exception {
        try (Connection c = conn(); Channel ch = c.createChannel()) {
            String q = "lab-ret-q";
            ch.queueDelete(q);
            ch.queueDeclare(q, true, false, false, null);

            int N = 100;
            for (int i = 0; i < N; i++) {
                ch.basicPublish("", q, null, ("v" + i).getBytes(StandardCharsets.UTF_8));
            }
            System.out.println("=== 1. 发送 " + N + " 条，队列深度 = " + depth(ch, q));

            // 消费 100 条并 ack
            int consumed = 0;
            while (consumed < N) {
                GetResponse r = ch.basicGet(q, false);
                if (r == null) break;
                ch.basicAck(r.getEnvelope().getDeliveryTag(), false);
                consumed++;
            }
            System.out.println("  消费并 ack 了 " + consumed + " 条");
            System.out.println("  消费完之后队列深度 = " + depth(ch, q) + "（消息已从 broker 删除）");

            // 换一个消费者再读：读不到
            GetResponse again = ch.basicGet(q, true);
            System.out.println("  另一个消费者再来读：" + (again == null ? "空（消息已经没了）" : "拿到 " + again.getMessageCount()));

            // 对照：不 ack 的消费
            for (int i = 0; i < 10; i++) ch.basicPublish("", q, null, "x".getBytes());
            GetResponse noAck = ch.basicGet(q, false);
            System.out.println("\n  对照：发 10 条，取 1 条但不 ack → 队列深度 = " + depth(ch, q) + "（仍在队列里，只是被标记 unacked）");
            ch.basicNack(noAck.getEnvelope().getDeliveryTag(), false, true);
            System.out.println("  nack(requeue=true) 后 → 队列深度 = " + depth(ch, q));
            ch.queueDelete(q);
        }
    }

    // ── 实验 2：扇出，3 个队列 ──

    static void fanout() throws Exception {
        try (Connection c = conn(); Channel ch = c.createChannel()) {
            String ex = "lab-fanout-ex";
            List<String> qs = List.of("lab-fan-q1", "lab-fan-q2", "lab-fan-q3");
            ch.exchangeDelete(ex);
            ch.exchangeDeclare(ex, "fanout", true, false, null);
            for (String q : qs) {
                ch.queueDelete(q);
                ch.queueDeclare(q, true, false, false, null);
                ch.queueBind(q, ex, "");
            }
            int N = 1000;
            for (int i = 0; i < N; i++) {
                ch.basicPublish(ex, "", null, ("v" + i).getBytes(StandardCharsets.UTF_8));
            }
            System.out.println("=== 2. 扇出：1 条消息发给 3 个系统（3 个队列 + 3 个 binding）");
            System.out.println("  发布 " + N + " 条到 fanout exchange");
            int total = 0;
            for (String q : qs) {
                int d = depth(ch, q);
                total += d;
                System.out.println("  队列 " + q + " 深度 = " + d);
            }
            System.out.println("  broker 上总存储 = " + total + " 条（同一份数据存了 " + (total / N) + " 份）");
            for (String q : qs) ch.queueDelete(q);
            ch.exchangeDelete(ex);
        }
    }

    // ── 实验 3：吞吐 ──

    static void throughput() throws Exception {
        System.out.println("=== 3. 10 万条 1KB：RabbitMQ 吞吐");
        int N = 100_000;
        byte[] payload = new byte[1024];
        Arrays.fill(payload, (byte) 'x');

        runThroughput("逐条 publish（无 confirm）", N, payload, false, 0);
        runThroughput("逐条 publish + 每条 waitForConfirms", N, payload, true, 0);
        runThroughput("批量 confirm（每 1000 条等一次）", N, payload, true, 1000);

        // 消费侧：同一条队列，prefetch 不同时的消费吞吐
        System.out.println("\n  消费侧（10 万条已在队列里）：");
        for (int prefetch : new int[]{1, 10, 100, 1000}) {
            runConsume(prefetch, 20_000, payload);
        }
    }

    /** 作用：量 prefetch 对消费吞吐的影响。先灌 N 条，再按指定 prefetch 消费完计时。 */
    static void runConsume(int prefetch, int N, byte[] payload) throws Exception {
        try (Connection c = conn()) {
            Channel ch = c.createChannel();
            String q = "lab-consume-q";
            ch.queueDelete(q);
            ch.queueDeclare(q, true, false, false, null);
            for (int i = 0; i < N; i++) ch.basicPublish("", q, null, payload);

            ch.basicQos(prefetch);
            long t0 = System.nanoTime();
            int got = 0;
            while (got < N) {
                GetResponse r = ch.basicGet(q, false);
                if (r == null) break;
                ch.basicAck(r.getEnvelope().getDeliveryTag(), false);
                got++;
            }
            long ms = (System.nanoTime() - t0) / 1_000_000;
            System.out.printf("    prefetch=%-5d 消费 %d 条 %5d ms  %8.0f 条/秒%n",
                prefetch, got, ms, got * 1000.0 / ms);
            ch.queueDelete(q);
        }
    }

    static void runThroughput(String label, int N, byte[] payload, boolean confirm, int batch) throws Exception {
        try (Connection c = conn(); Channel ch = c.createChannel()) {
            String q = "lab-tp-q";
            ch.queueDelete(q);
            ch.queueDeclare(q, true, false, false, null);
            if (confirm) ch.confirmSelect();

            long t0 = System.nanoTime();
            for (int i = 0; i < N; i++) {
                ch.basicPublish("", q, null, payload);
                if (confirm && batch == 0) ch.waitForConfirmsOrDie(10_000);
                if (confirm && batch > 0 && (i + 1) % batch == 0) ch.waitForConfirmsOrDie(10_000);
            }
            if (confirm && batch > 0 && N % batch != 0) ch.waitForConfirmsOrDie(10_000);
            long ms = (System.nanoTime() - t0) / 1_000_000;
            double rate = N * 1000.0 / ms;
            System.out.printf("  %-34s %6d ms  %9.0f 条/秒%n", label, ms, rate);
            ch.queueDelete(q);
        }
    }

    // ── 实验 4：顺序 ──

    static void order() throws Exception {
        System.out.println("=== 4. 顺序：同一用户的 3 条事件，多消费者下是否乱序");
        try (Connection c = conn(); Channel ch = c.createChannel()) {
            String q = "lab-order-q";
            ch.queueDelete(q);
            ch.queueDeclare(q, true, false, false, null);
            for (String ev : List.of("下单", "支付", "发货")) {
                ch.basicPublish("", q, null, ev.getBytes(StandardCharsets.UTF_8));
            }
            System.out.println("  单消费者按顺序读：");
            List<String> single = new ArrayList<>();
            for (int i = 0; i < 3; i++) {
                GetResponse r = ch.basicGet(q, true);
                if (r != null) single.add(new String(r.getBody(), StandardCharsets.UTF_8));
            }
            System.out.println("    " + single);

            // 多消费者：两个 channel 竞争同一条队列
            for (String ev : List.of("下单", "支付", "发货")) {
                ch.basicPublish("", q, null, ev.getBytes(StandardCharsets.UTF_8));
            }
            System.out.println("  两个消费者竞争同一队列（每个消息只给其中一个）：");
            ExecutorService pool = Executors.newFixedThreadPool(2);
            List<Future<String>> fs = new ArrayList<>();
            for (int w = 0; w < 2; w++) {
                final int id = w;
                fs.add(pool.submit(() -> {
                    try (Connection c2 = conn(); Channel ch2 = c2.createChannel()) {
                        List<String> got = new ArrayList<>();
                        for (int i = 0; i < 5; i++) {
                            GetResponse r = ch2.basicGet(q, true);
                            if (r == null) break;
                            got.add(new String(r.getBody(), StandardCharsets.UTF_8));
                            Thread.sleep(20);
                        }
                        return "消费者" + id + " 拿到 " + got;
                    }
                }));
            }
            for (Future<String> f : fs) System.out.println("    " + f.get(10, TimeUnit.SECONDS));
            pool.shutdown();
            System.out.println("    → 两条消息被分给了两个消费者，处理顺序无法保证");
            ch.queueDelete(q);
        }
    }
}
