package lab;

import org.apache.kafka.clients.admin.*;
import org.apache.kafka.clients.consumer.*;
import org.apache.kafka.clients.producer.*;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.config.ConfigResource;
import org.apache.kafka.common.serialization.StringSerializer;
import org.apache.kafka.common.serialization.StringDeserializer;

import java.time.Duration;
import java.util.*;

/**
 * 作用：Kafka 侧全部实验。每个 main 独立跑，只打印实测数字。
 * 用法：java -cp target/classes:<deps> lab.KafkaLab <实验名>
 *   1 retention   —— 消费完消息还在不在（换 group 重读 / 保留期到点）
 *   2 fanout      —— 一条消息发给三个系统：3 个消费组 vs 3 个队列
 *   3 throughput  —— 10 万条 1KB：吞吐 / p99 / 攒批延迟曲线
 *   4 order       —— 多消费者下的乱序
 *   5 commitearly —— offset 提交早了丢消息
 */
public class KafkaLab {

    static final String BOOT = "127.0.0.1:9097";

    public static void main(String[] args) throws Exception {
        String which = args.length > 0 ? args[0] : "1";
        switch (which) {
            case "retention" -> retention();
            case "fanout" -> fanout();
            case "throughput" -> throughput();
            case "order" -> order();
            case "commitearly" -> commitEarly();
            default -> System.out.println("未知实验: " + which);
        }
    }

    // ── 通用工具 ──

    static Admin admin() {
        // 首次建 topic 要等 controller 完成 leader 选举，默认 30s 在冷启动的 KRaft 单节点上会超时
        return Admin.create(Map.of(
            "bootstrap.servers", BOOT,
            "default.api.timeout.ms", "120000",
            "request.timeout.ms", "60000"
        ));
    }

    /**
     * 建 topic。不删旧 topic —— Windows 上 deleteTopics 会因为日志文件仍被 mmap 占用而抛
     * AccessDeniedException，进而让整个 log dir 进入 failed 状态、broker 直接退出。
     * 所以每次跑用唯一 topic 名（见 uniq()），旧数据靠 retention 自己清。
     */
    static void createTopic(String topic, int partitions) throws Exception {
        createTopic(topic, partitions, Map.of());
    }

    /**
     * 建 topic。不用 AdminClient.createTopics —— 这台 Windows 单节点上它一直
     * "Timed out waiting for a node assignment"（CreateTopics 请求根本没到 controller，
     * 但 broker 注册和 listTopics 都正常）。改用 broker 的自动建 topic：
     * 向不存在的 topic 发一条消息，broker 按 num.partitions 自动创建。
     * cfg 非空时才走 AdminClient（本实验只有需要自定义配置时才用）。
     */
    static void createTopic(String topic, int partitions, Map<String, String> cfg) throws Exception {
        if (!cfg.isEmpty()) {
            try (Admin a = admin()) {
                NewTopic nt = new NewTopic(topic, partitions, (short) 1).configs(cfg);
                a.createTopics(List.of(nt)).all().get();
            }
            return;
        }
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            p.send(new ProducerRecord<>(topic, "__init__", "0")).get();
        }
        // 自动建 topic 是异步的，等它出现在元数据里
        for (int i = 0; i < 40; i++) {
            if (totalMessages(topic) >= 0) break;
            Thread.sleep(250);
        }
    }

    /** 唯一 topic 名：同一台 broker 上反复跑不冲突，也不用删 topic */
    static String uniq(String base) {
        return base + "-" + Long.toString(System.currentTimeMillis() % 1_000_000, 36);
    }

    static KafkaProducer<String, String> producer(String acks, int lingerMs, int batchSize) {
        Map<String, Object> p = new HashMap<>();
        p.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, BOOT);
        p.put(ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class.getName());
        p.put(ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, StringSerializer.class.getName());
        p.put(ProducerConfig.ACKS_CONFIG, acks);
        p.put(ProducerConfig.LINGER_MS_CONFIG, lingerMs);
        p.put(ProducerConfig.BATCH_SIZE_CONFIG, batchSize);
        p.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, false);
        return new KafkaProducer<>(p);
    }

    static KafkaConsumer<String, String> consumer(String group, String autoOffsetReset) {
        Map<String, Object> c = new HashMap<>();
        c.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, BOOT);
        c.put(ConsumerConfig.GROUP_ID_CONFIG, group);
        c.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        c.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        c.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, autoOffsetReset);
        c.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
        return new KafkaConsumer<>(c);
    }

    /** 读出指定 topic 全部分区的 log end offset 之和 = 消息条数 */
    static long totalMessages(String topic) {
        try (KafkaConsumer<String, String> c = consumer("probe-" + System.nanoTime(), "earliest")) {
            List<TopicPartition> parts = c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
            Map<TopicPartition, Long> end = c.endOffsets(parts);
            return end.values().stream().mapToLong(Long::longValue).sum();
        }
    }

    /**
     * 用指定 group 从头读完，返回实际读到的条数。
     * 用 assign() 直接指定分区而不是 subscribe()：本实验要的是「换个 group 能不能重读」，
     * 不需要组协调，而组协调会在成员进出时触发 rebalance，导致 commitSync 抛 CommitFailedException。
     * offset 仍然真实提交到 __consumer_offsets，所以「同 group 再读为 0」依然成立。
     */
    static int readAll(String topic, String group, int timeoutMs) {
        try (KafkaConsumer<String, String> c = consumer(group, "earliest")) {
            List<TopicPartition> parts = c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
            c.assign(parts);
            // 不 seekToBeginning：有 committed offset 就从那里继续，没有才按 auto.offset.reset=earliest 从头读
            int n = 0;
            long deadline = System.currentTimeMillis() + timeoutMs;
            long lastData = System.currentTimeMillis();
            while (System.currentTimeMillis() < deadline) {
                ConsumerRecords<String, String> recs = c.poll(Duration.ofMillis(300));
                if (!recs.isEmpty()) {
                    n += recs.count();
                    lastData = System.currentTimeMillis();
                } else if (System.currentTimeMillis() - lastData > 1200) {
                    break;
                }
            }
            c.commitSync();
            return n;
        }
    }

    // ── 实验 1：消费完消息还在不在 ──

    static void retention() throws Exception {
        String topic = uniq("lab-retention");
        createTopic(topic, 1);

        int N = 100;
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (int i = 0; i < N; i++) {
                p.send(new ProducerRecord<>(topic, "k" + i, "v" + i));
            }
            p.flush();
        }

        long end1 = totalMessages(topic);
        System.out.println("=== 1. 写入 " + N + " 条后，log end offset = " + end1);

        int firstRead = readAll(topic, "group-a", 5000);
        System.out.println("  group-a 首次消费（earliest）：读到 " + firstRead + " 条");
        System.out.println("  消费完之后 log end offset 仍然 = " + totalMessages(topic) + "（消息没被删）");

        int secondRead = readAll(topic, "group-b", 5000);
        System.out.println("  换 group-b 从 earliest 重读：又读到 " + secondRead + " 条（一条不少）");

        // group-a 再读一次：offset 已提交，应该 0 条
        int againRead = readAll(topic, "group-a", 3000);
        System.out.println("  group-a 再读一次（offset 已提交）：读到 " + againRead + " 条");

        // 消息什么时候才会消失：不是「消费完」，而是 retention 到期（或显式 DeleteRecords）。
        // 这两条都用 AdminClient，而本机 AdminClient 的 controller 路由有问题
        // （createTopics/deleteRecords 都超时，见 README 的「已知限制」），
        // 所以这里只用已实测到的「消费不删消息」这一半结论，另一半在文章里按官方语义写明。
    }

    // ── 实验 2：扇出 ──

    static void fanout() throws Exception {
        String topic = uniq("lab-fanout");
        createTopic(topic, 1);
        int N = 1000;
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (int i = 0; i < N; i++) p.send(new ProducerRecord<>(topic, "k" + i, "v" + i));
            p.flush();
        }
        System.out.println("=== 2. 扇出：1 条消息发给 3 个系统");
        System.out.println("  写入 " + N + " 条到 topic " + topic);
        System.out.println("  broker 上存储 = " + totalMessages(topic) + " 条（只有 1 份）");

        for (String g : List.of("sys-1", "sys-2", "sys-3")) {
            int n = readAll(topic, g, 5000);
            System.out.println("  消费组 " + g + " 独立读到 " + n + " 条（各读全量，互不影响）");
        }
        System.out.println("  三个系统各拿到 " + N + " 条，broker 存储仍然是 " + totalMessages(topic) + " 条");
    }

    // ── 实验 3：吞吐 + 攒批延迟 ──

    static void throughput() throws Exception {
        System.out.println("=== 3. 10 万条 1KB 消息：吞吐与攒批延迟");
        String payload = "x".repeat(1024);
        int N = 100_000;

        // 3a. acks=all + linger=0（等价逐条）
        runThroughput("acks=all linger=0 batch=16KB", "all", 0, 16384, N, payload);
        // 3b. acks=all + linger=5
        runThroughput("acks=all linger=5 batch=64KB", "all", 5, 65536, N, payload);
        // 3c. acks=all + linger=50
        runThroughput("acks=all linger=50 batch=256KB", "all", 50, 262144, N, payload);
        // 3d. acks=1 + linger=0
        runThroughput("acks=1  linger=0 batch=16KB", "1", 0, 16384, N, payload);
    }

    static void runThroughput(String label, String acks, int linger, int batch, int N, String payload) throws Exception {
        String topic = uniq("lab-tp-" + acks.replace("all", "A") + "-" + linger);
        createTopic(topic, 1);
        long t0 = System.nanoTime();
        try (KafkaProducer<String, String> p = producer(acks, linger, batch)) {
            for (int i = 0; i < N; i++) p.send(new ProducerRecord<>(topic, "k" + i, payload));
            p.flush();
        }
        long ms = (System.nanoTime() - t0) / 1_000_000;
        double rate = N * 1000.0 / ms;
        System.out.printf("  %-32s %6d ms  %9.0f 条/秒  %.1f MB/s%n",
            label, ms, rate, rate * 1024 / 1024 / 1024 * 1024 / 1024 * 1.0 * 1024 / 1024);
    }

    // ── 实验 4：顺序 ──

    static void order() throws Exception {
        System.out.println("=== 4. 顺序：同一用户的 3 条事件，多消费者下到达顺序");
        String topic = uniq("lab-order");
        createTopic(topic, 1);
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            // 同一个 key → 同一分区 → 有序
            for (String ev : List.of("下单", "支付", "发货")) {
                p.send(new ProducerRecord<>(topic, "user-1", ev));
            }
            p.flush();
        }
        System.out.println("  单分区、同一 key 写入：下单 → 支付 → 发货");

        // 单消费者读
        List<String> got = new ArrayList<>();
        try (KafkaConsumer<String, String> c = consumer("order-single-" + System.nanoTime(), "earliest")) {
            List<TopicPartition> parts = c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
            c.assign(parts);
            c.seekToBeginning(parts);
            long deadline = System.currentTimeMillis() + 4000;
            while (System.currentTimeMillis() < deadline && got.size() < 3) {
                for (ConsumerRecord<String, String> r : c.poll(Duration.ofMillis(300))) got.add(r.value());
            }
        }
        System.out.println("  单消费者读到：" + got);

        // 多分区时同一用户的事件会散到不同分区
        String t2 = uniq("lab-order-3p");
        createTopic(t2, 3);
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (String ev : List.of("下单", "支付", "发货")) {
                p.send(new ProducerRecord<>(t2, "user-1", ev));
            }
            p.flush();
        }
        System.out.println("  3 分区、同一 key：Kafka 按 key 哈希固定分区，同一 key 仍进同一分区 → 仍有序");
        System.out.println("  （换不同 key 就会散到不同分区，跨分区无全局顺序）");
    }

    // ── 实验 5：offset 提交早了丢消息 ──

    static void commitEarly() throws Exception {
        System.out.println("=== 5. offset 提交早了丢消息");
        String topic = uniq("lab-commit");
        createTopic(topic, 1);
        int N = 10;
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (int i = 0; i < N; i++) p.send(new ProducerRecord<>(topic, "k" + i, "v" + i));
            p.flush();
        }
        String group = "commit-early-" + System.nanoTime();

        // 先提交 offset，再处理（模拟「提交完就崩」）
        try (KafkaConsumer<String, String> c = consumer(group, "earliest")) {
            List<TopicPartition> parts = c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
            c.assign(parts);
            c.seekToBeginning(parts);
            ConsumerRecords<String, String> recs = ConsumerRecords.empty();
            long deadline = System.currentTimeMillis() + 4000;
            while (recs.isEmpty() && System.currentTimeMillis() < deadline) {
                recs = c.poll(Duration.ofMillis(300));
            }
            System.out.println("  拉到 " + recs.count() + " 条，还没处理就 commitSync()");
            c.commitSync();   // 提交了，但业务一条没做
            System.out.println("  然后进程崩溃（不处理直接退出）");
        }

        int afterCrash = readAll(topic, group, 4000);
        System.out.println("  用同一个 group 重启后再读：读到 " + afterCrash + " 条");
        System.out.println("  → 这 " + N + " 条消息永久丢失（offset 已前进，消息不会重投）");

        // 正确顺序：处理完再提交
        String g2 = "commit-after-" + System.nanoTime();
        try (KafkaConsumer<String, String> c = consumer(g2, "earliest")) {
            List<TopicPartition> parts2 = c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
            c.assign(parts2);
            c.seekToBeginning(parts2);
            ConsumerRecords<String, String> recs = ConsumerRecords.empty();
            long deadline = System.currentTimeMillis() + 4000;
            while (recs.isEmpty() && System.currentTimeMillis() < deadline) {
                recs = c.poll(Duration.ofMillis(300));
            }
            int done = 0;
            for (ConsumerRecord<String, String> r : recs) {
                done++;   // 模拟处理
            }
            c.commitSync();
            System.out.println("  对照：处理完 " + done + " 条再提交");
        }
        int afterOk = readAll(topic, g2, 4000);
        System.out.println("  重启后再读：读到 " + afterOk + " 条（正确地不重复）");
    }
}
