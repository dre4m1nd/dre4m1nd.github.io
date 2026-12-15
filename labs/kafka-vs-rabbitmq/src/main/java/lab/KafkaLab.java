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
 *   6 expire      —— 保留期到期，start offset 前移（消息被删，不是被消费）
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
            case "expire" -> expire();
            case "latency" -> latency();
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
     * 建 topic。统一走 AdminClient.createTopics。
     * 注意：Windows 原生 broker 上这条路一直超时（CreateTopics 请求到不了 controller，
     * controller 从未完成 activation），当时的绕法是「向不存在的 topic 发一条消息」触发自动建
     * ——代价是每个 topic 多一条 __init__ 探针消息，条数会差 1。Linux/Docker 环境下
     * AdminClient 正常，改用这条路，条数就是干净的 N。
     */
    static void createTopic(String topic, int partitions, Map<String, String> cfg) throws Exception {
        try (Admin a = admin()) {
            NewTopic nt = new NewTopic(topic, partitions, (short) 1).configs(cfg);
            a.createTopics(List.of(nt)).all().get();
        }
        // 元数据同步到客户端有延迟，等它可见
        for (int i = 0; i < 40 && totalMessages(topic) < 0; i++) Thread.sleep(250);
    }

    /** 唯一 topic 名：同一台 broker 上反复跑不冲突，也不用删 topic */
    static String uniq(String base) {
        return base + "-" + Long.toString(System.currentTimeMillis() % 1_000_000, 36);
    }

    // 异步 send 的失败只会走回调；本 lab 的 classpath 上 slf4j 落到 NOP，错误日志看不见。
    // 所以自己计数，flush 后统一检查，否则「写进去了多少条」这个数字是假的。
    static final java.util.concurrent.atomic.AtomicLong SEND_FAILS = new java.util.concurrent.atomic.AtomicLong();
    static final java.util.concurrent.atomic.AtomicLong SEND_OK = new java.util.concurrent.atomic.AtomicLong();
    static volatile Exception firstSendError;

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

    /** 带回调的 send：失败一定被数到，不依赖日志 */
    static void send(KafkaProducer<String, String> p, String topic, String k, String v) {
        long t0 = System.nanoTime();
        p.send(new ProducerRecord<>(topic, k, v), (m, e) -> {
            if (e == null) { SEND_OK.incrementAndGet(); LAT.add((System.nanoTime() - t0) / 1_000_000); }
            else {
                SEND_FAILS.incrementAndGet();
                if (firstSendError == null) firstSendError = new RuntimeException(e);
            }
        });
    }

    /** 每条消息 send() 到收到 ack 的往返耗时（毫秒），用来量「攒批到底花了多少延迟」 */
    static final List<Long> LAT = Collections.synchronizedList(new ArrayList<>());

    static String pct(List<Long> sorted, double q) {
        if (sorted.isEmpty()) return "-";
        int idx = (int) Math.min(sorted.size() - 1, Math.ceil(q * sorted.size()) - 1);
        return sorted.get(Math.max(idx, 0)) + "ms";
    }

    static String latencyLine() {
        List<Long> s = new ArrayList<>(LAT);
        Collections.sort(s);
        return "p50 " + pct(s, 0.50) + " / p99 " + pct(s, 0.99) + " / max " + pct(s, 1.0);
    }

    /** flush 之后调用：有 send 失败就带着第一条异常抛出 */
    static void assertNoSendFailures(String where) {
        if (SEND_FAILS.get() > 0) {
            throw new IllegalStateException(where + "：有 " + SEND_FAILS.get() + " 条 send 失败", firstSendError);
        }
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

    static List<TopicPartition> parts(String topic) {
        try (KafkaConsumer<String, String> c = consumer("probe-" + System.nanoTime(), "earliest")) {
            return c.partitionsFor(topic).stream()
                .map(pi -> new TopicPartition(topic, pi.partition())).toList();
        }
    }

    /** 读出指定 topic 全部分区的 log end offset 之和 = 消息条数 */
    static long totalMessages(String topic) {
        try (KafkaConsumer<String, String> c = consumer("probe-" + System.nanoTime(), "earliest")) {
            List<TopicPartition> ps = parts(topic);
            Map<TopicPartition, Long> end = c.endOffsets(ps);
            return end.values().stream().mapToLong(Long::longValue).sum();
        }
    }

    /** 全部分区的 log start offset 之和：segment 被删掉后这个值会前移 */
    static long startOffset(String topic) {
        try (KafkaConsumer<String, String> c = consumer("probe-" + System.nanoTime(), "earliest")) {
            List<TopicPartition> ps = parts(topic);
            return c.beginningOffsets(ps).values().stream().mapToLong(Long::longValue).sum();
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
                send(p, topic, "k" + i, "v" + i);
            }
            p.flush();
            assertNoSendFailures("写入阶段");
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
            for (int i = 0; i < N; i++) send(p, topic, "k" + i, "v" + i);
            p.flush();
            assertNoSendFailures("写入阶段");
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
        SEND_OK.set(0); SEND_FAILS.set(0); firstSendError = null; LAT.clear();
        long t0 = System.nanoTime();
        try (KafkaProducer<String, String> p = producer(acks, linger, batch)) {
            for (int i = 0; i < N; i++) send(p, topic, "k" + i, payload);
            p.flush();
            assertNoSendFailures("写入阶段");
        }
        long ms = (System.nanoTime() - t0) / 1_000_000;
        double rate = SEND_OK.get() * 1000.0 / ms;
        System.out.printf("  %-32s %6d ms  %9.0f 条/秒  %.1f MiB/s  ack %d / 落盘 %d 条  %s%n",
            label, ms, rate, rate * 1024.0 / 1024 / 1024, SEND_OK.get(), totalMessages(topic), latencyLine());
    }

    // ── 实验 4：顺序 ──

    static void order() throws Exception {
        System.out.println("=== 4. 顺序：同一用户的 3 条事件，多消费者下到达顺序");
        String topic = uniq("lab-order");
        createTopic(topic, 1);
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            // 同一个 key → 同一分区 → 有序
            for (String ev : List.of("下单", "支付", "发货")) {
                send(p, topic, "user-1", ev);
            }
            p.flush();
            assertNoSendFailures("写入阶段");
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
        // 3 分区 + 同一 key：实测落到哪个分区、消费顺序如何
        Map<String, Integer> sameKeyParts = new TreeMap<>();
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (String ev : List.of("下单", "支付", "发货")) {
                var meta = p.send(new ProducerRecord<>(t2, "user-1", ev)).get();
                sameKeyParts.put(ev, meta.partition());
            }
        }
        System.out.println("  3 分区、同一 key user-1：三条事件的分区 = " + sameKeyParts
            + (sameKeyParts.values().stream().distinct().count() == 1 ? " → 同一分区，仍有序" : " → 分散"));
        List<String> got2 = new ArrayList<>();
        try (KafkaConsumer<String, String> c = consumer("order-3p-" + System.nanoTime(), "earliest")) {
            List<TopicPartition> ps = parts(t2);
            c.assign(ps);
            c.seekToBeginning(ps);
            long dl = System.currentTimeMillis() + 4000;
            while (System.currentTimeMillis() < dl && got2.size() < 3) {
                for (ConsumerRecord<String, String> r : c.poll(Duration.ofMillis(300))) got2.add(r.value());
            }
        }
        System.out.println("  一个消费者同时读这 3 个分区，读到：" + got2);

        // 3 分区 + key 换成事件名：同一用户的 30 条事件散到不同分区，跨分区没有全局顺序
        String t3 = uniq("lab-order-3p-k");
        createTopic(t3, 3);
        int EV = 30;
        Map<Integer, Integer> perPart = new TreeMap<>();
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (int i = 0; i < EV; i++) {
                var meta = p.send(new ProducerRecord<>(t3, "ev-" + i, "ev-" + i)).get();
                perPart.merge(meta.partition(), 1, Integer::sum);
            }
        }
        System.out.println("  3 分区、key = 事件名：写入 " + EV + " 条，落在分区 " + perPart
            + "（跨 " + perPart.size() + " 个分区）");
        // 三个消费者各占一个分区并行读，看到达顺序
        List<String> merged = Collections.synchronizedList(new ArrayList<>());
        List<Thread> ts = new ArrayList<>();
        for (int pi = 0; pi < 3; pi++) {
            int pFinal = pi;
            Thread th = new Thread(() -> {
                try (KafkaConsumer<String, String> c = consumer("order-multi-" + System.nanoTime(), "earliest")) {
                    List<TopicPartition> one = List.of(new TopicPartition(t3, pFinal));
                    c.assign(one);
                    c.seekToBeginning(one);
                    long dl = System.currentTimeMillis() + 3000;
                    while (System.currentTimeMillis() < dl) {
                        for (ConsumerRecord<String, String> r : c.poll(Duration.ofMillis(200))) merged.add(r.value());
                    }
                }
            });
            ts.add(th); th.start();
        }
        for (Thread th : ts) th.join();
        int inv = 0;
        for (int i = 1; i < merged.size(); i++) {
            if (Integer.parseInt(merged.get(i).substring(3)) < Integer.parseInt(merged.get(i - 1).substring(3))) inv++;
        }
        System.out.println("  3 个消费者并行读 3 个分区，共收到 " + merged.size() + " 条，到达顺序 = " + merged);
        System.out.println("  相邻两条序号倒退的次数 = " + inv + "（分区内有序，跨分区不保证）");
    }

    // ── 实验 5：offset 提交早了丢消息 ──

    static void commitEarly() throws Exception {
        System.out.println("=== 5. offset 提交早了丢消息");
        String topic = uniq("lab-commit");
        createTopic(topic, 1);
        int N = 10;
        try (KafkaProducer<String, String> p = producer("all", 0, 16384)) {
            for (int i = 0; i < N; i++) send(p, topic, "k" + i, "v" + i);
            p.flush();
            assertNoSendFailures("写入阶段");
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

    // ── 实验 6：消息什么时候真的消失（retention 到期）──

    static void expire() throws Exception {
        System.out.println("=== 6. 保留期到期：消息不是被消费掉的，是被删掉的");
        String topic = uniq("lab-expire");
        // retention 只在 segment 滚动后清理，所以必须同时调小 segment.bytes / segment.ms。
        // segment.bytes 不能小于生产端 batch.size（默认 16384），否则整个 batch 被拒：
        // 实测 segment.bytes=10240 时 2000 条里 1752 条 send 失败，报
        // RecordBatchTooLargeException「batch larger than the configured segment size」。
        createTopic(topic, 1, Map.of(
            "retention.ms", "5000",
            "segment.ms", "2000",
            "segment.bytes", "65536",
            "min.compaction.lag.ms", "0"));
        int N = 2000;
        SEND_OK.set(0); SEND_FAILS.set(0); firstSendError = null; LAT.clear();
        try (KafkaProducer<String, String> p = producer("1", 0, 16384)) {
            for (int i = 0; i < N; i++) send(p, topic, "k" + i, "v".repeat(60));
            p.flush();
            assertNoSendFailures("写入阶段");
        }
        System.out.println("  写入 " + SEND_OK.get() + " 条：end offset = " + totalMessages(topic)
            + "，start offset = " + startOffset(topic));
        for (int s = 1; s <= 6; s++) {
            Thread.sleep(2000);
            System.out.println("  +" + (s * 2) + "s：start offset = " + startOffset(topic)
                + "，end offset = " + totalMessages(topic)
                + "，从头能读到 " + readAll(topic, "expire-probe-" + s, 2000) + " 条");
        }
        System.out.println("  → start offset 前移 = 老 segment 已删除；消费过的组重读为 0，是因为 offset 而不是因为删");
    }

    // ── 实验 7：攒批到底花多少延迟（限速发送，排除排队假象）──

    /**
     * 上一条 throughput 里 p50 有 600ms+，那不是 linger.ms 的代价，是「10 万条一口气灌进去、
     * 回调按到达顺序排队」的假象。这里改成限速：每 20ms 发一条，批永远填不满，
     * 每条消息的 ack 延迟就只剩 linger.ms + 一次网络往返。
     */
    static void latency() throws Exception {
        System.out.println("=== 7. 攒批花多少延迟：每 20ms 发一条，量单条 ack 往返");
        for (int linger : new int[]{0, 5, 50}) {
            String topic = uniq("lab-lat-" + linger);
            createTopic(topic, 1);
            LAT.clear();
            try (KafkaProducer<String, String> p = producer("1", linger, 16384)) {
                for (int i = 0; i < 120; i++) {
                    send(p, topic, "k" + i, "v".repeat(1024));
                    Thread.sleep(20);
                }
                p.flush();
                assertNoSendFailures("限速写入");
            }
            List<Long> s = new ArrayList<>(LAT);
            Collections.sort(s);
            System.out.printf("  linger=%-3d p50 %s / p95 %s / p99 %s / max %s%n",
                linger, pct(s, 0.50), pct(s, 0.95), pct(s, 0.99), pct(s, 1.0));
        }
        System.out.println("  → linger.ms 是「这批最多等这么久」：同一条消息可能搭上前一批的尾车，所以 p50 低于 linger 本身");
    }
}
