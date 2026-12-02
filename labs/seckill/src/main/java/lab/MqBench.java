package lab;

import com.rabbitmq.client.AMQP;
import com.rabbitmq.client.Channel;
import com.rabbitmq.client.DefaultConsumer;
import com.rabbitmq.client.Envelope;
import com.rabbitmq.client.GetResponse;
import com.rabbitmq.client.MessageProperties;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 削峰：接口只入队，落单交给消费者。
 *
 * 跑法：mvn -q compile exec:java -Dexec.mainClass=lab.MqBench
 * 依赖：RabbitMQ 在 5674（docker run -d -p 5674:5672 -p 15674:15672 --name rabbit-seckill rabbitmq:4-management）
 *
 * 核心结论：入队快，不代表处理完。吞吐在消费端，prefetch 是最大的杠杆。
 */
public class MqBench {

    static final String QUEUE = "seckill.orders";

    public static void main(String[] a) throws Exception {
        var cf = new com.rabbitmq.client.ConnectionFactory();
        cf.setHost("127.0.0.1");
        cf.setPort(5674);
        cf.setUsername("guest");
        cf.setPassword("guest");

        try (var conn = cf.newConnection()) {
            try (Channel ch = conn.createChannel()) {
                ch.queueDeclare(QUEUE, true, false, false, null);
                ch.queuePurge(QUEUE);
            }

            // 1. 入队耗时
            int n = 500;
            long t0 = System.nanoTime();
            try (Channel ch = conn.createChannel()) {
                ch.confirmSelect();
                for (int i = 0; i < n; i++) {
                    ch.basicPublish("", QUEUE, MessageProperties.PERSISTENT_TEXT_PLAIN,
                            ("order-" + i).getBytes(StandardCharsets.UTF_8));
                }
                ch.waitForConfirmsOrDie(10_000);
            }
            long enqueueMs = (System.nanoTime() - t0) / 1_000_000;
            System.out.printf("=== 入队 %d 条：%d ms（接口只做这一步就返回）%n", n, enqueueMs);

            // 2. 单消费者逐条处理
            t0 = System.nanoTime();
            int done = 0;
            try (Channel ch = conn.createChannel()) {
                while (true) {
                    GetResponse r = ch.basicGet(QUEUE, false);
                    if (r == null) break;
                    Thread.sleep(2);          // 模拟落单的业务耗时
                    ch.basicAck(r.getEnvelope().getDeliveryTag(), false);
                    done++;
                }
            }
            long consumeMs = (System.nanoTime() - t0) / 1_000_000;
            System.out.printf("=== 单消费者逐条处理 %d 条：%d ms（%.0f 条/秒）%n",
                    done, consumeMs, done * 1000.0 / Math.max(1, consumeMs));

            // 3. prefetch 对吞吐的影响
            System.out.println("\n=== prefetch 对消费吞吐的影响（2000 条）");
            for (int pf : new int[]{1, 10, 100}) {
                try (Channel ch = conn.createChannel()) { ch.queuePurge(QUEUE); }
                try (Channel ch = conn.createChannel()) {
                    for (int i = 0; i < 2000; i++) {
                        ch.basicPublish("", QUEUE, null, "x".getBytes(StandardCharsets.UTF_8));
                    }
                }
                AtomicInteger got = new AtomicInteger();
                CountDownLatch finished = new CountDownLatch(1);
                long s = System.nanoTime();
                try (Channel ch = conn.createChannel()) {
                    ch.basicQos(pf);
                    ch.basicConsume(QUEUE, false, new DefaultConsumer(ch) {
                        @Override
                        public void handleDelivery(String tag, Envelope env,
                                                   AMQP.BasicProperties props, byte[] body)
                                throws java.io.IOException {
                            if (got.incrementAndGet() >= 2000) finished.countDown();
                            getChannel().basicAck(env.getDeliveryTag(), false);
                        }
                    });
                    finished.await(60, TimeUnit.SECONDS);
                }
                System.out.printf("  prefetch=%3d：2000 条 %5d ms%n",
                        pf, (System.nanoTime() - s) / 1_000_000);
            }

            try (Channel ch = conn.createChannel()) { ch.queuePurge(QUEUE); }
        }
    }
}
