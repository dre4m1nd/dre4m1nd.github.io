package lab;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * MySQL 兜底层：Redis 预扣之后，最终落库要靠数据库自己也不超卖。
 *
 * 跑法：mvn -q compile exec:java -Dexec.mainClass=lab.DbBench
 * 依赖：MySQL 8.4 在 3307，库 seckill（见 labs/seckill/sql/init.sql）
 */
public class DbBench {

    static final String URL =
            "jdbc:mysql://127.0.0.1:3307/seckill?useSSL=false&allowPublicKeyRetrieval=true";
    static final int STOCK = 100;
    static final int THREADS = 200;

    /**
     * 必须用连接池：200 个线程各开一条连接会直接撞 MySQL 的 max_connections（默认 151）。
     * 这本身就是「高并发」的第一个瓶颈 —— 不是库存算法，是连接管理。
     */
    static com.zaxxer.hikari.HikariDataSource ds;

    public static void main(String[] a) throws Exception {
        var cfg = new com.zaxxer.hikari.HikariConfig();
        cfg.setJdbcUrl(URL);
        cfg.setUsername("root");
        cfg.setPassword("");
        cfg.setMaximumPoolSize(20);
        cfg.setConnectionTimeout(10_000);
        ds = new com.zaxxer.hikari.HikariDataSource(cfg);

        try (Connection c = ds.getConnection();
             Statement s = c.createStatement()) {
            s.executeUpdate("create table if not exists stock ("
                    + "id int primary key, qty int not null, version int not null default 0"
                    + ") engine=innodb");
        }

        run("先 SELECT 再 UPDATE（无保护）", DbBench::naive);
        run("无条件 UPDATE qty = qty - 1", DbBench::unconditional);
        run("条件更新 where qty >= 1", DbBench::conditional);
        run("CAS + version 字段", DbBench::casVersion);
        run("SELECT ... FOR UPDATE", DbBench::forUpdate);

        ds.close();
    }

    interface Scenario { boolean buy() throws Exception; }

    static void run(String name, Scenario sc) throws Exception {
        try (Connection c = ds.getConnection();
             Statement s = c.createStatement()) {
            s.executeUpdate("replace into stock(id, qty, version) values(1, " + STOCK + ", 0)");
        }

        AtomicInteger ok = new AtomicInteger();
        AtomicInteger retries = new AtomicInteger();
        long t0 = System.nanoTime();
        Env.blast(THREADS, i -> {
            if (sc.buy()) ok.incrementAndGet();
        });
        long ms = (System.nanoTime() - t0) / 1_000_000;

        int left;
        try (Connection c = ds.getConnection();
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("select qty from stock where id = 1")) {
            rs.next();
            left = rs.getInt(1);
        }
        String verdict = left < 0 ? "[BAD] 超卖 " + (-left) + " 件"
                : (left > 0 ? "[BAD] 只卖出 " + (STOCK - left) + " 件，剩 " + left : "[OK] 恰好卖完");
        System.out.printf("  %-30s 成功 %4d、库存剩 %5d、%4d ms  %s%n",
                name, ok.get(), left, ms, verdict);
    }

    /** 读和写之间没有保护：所有线程读到同一个值，最后写入者覆盖前面所有 —— 丢失更新 */
    static boolean naive() throws Exception {
        try (Connection c = ds.getConnection()) {
            int q;
            try (PreparedStatement ps = c.prepareStatement("select qty from stock where id = 1");
                 ResultSet rs = ps.executeQuery()) {
                rs.next();
                q = rs.getInt(1);
            }
            if (q <= 0) return false;
            try (PreparedStatement ps = c.prepareStatement("update stock set qty = ? where id = 1")) {
                ps.setInt(1, q - 1);
                ps.executeUpdate();
            }
            return true;
        }
    }

    /** 扣减是原子的，但没有「够不够」的判断 —— 一路扣到负数 */
    static boolean unconditional() throws Exception {
        try (Connection c = ds.getConnection();
             PreparedStatement ps = c.prepareStatement(
                     "update stock set qty = qty - 1 where id = 1")) {
            ps.executeUpdate();
            return true;
        }
    }

    /** 一条 SQL 同时做到原子和正确，且不需要重试 */
    static boolean conditional() throws Exception {
        try (Connection c = ds.getConnection();
             PreparedStatement ps = c.prepareStatement(
                     "update stock set qty = qty - 1 where id = 1 and qty >= 1")) {
            return ps.executeUpdate() == 1;
        }
    }

    /** 比对 version，失败就重读重试 —— 重试次数随并发线性上涨 */
    static boolean casVersion() throws Exception {
        try (Connection c = ds.getConnection()) {
            for (int attempt = 0; attempt < 500; attempt++) {
                int q, v;
                try (PreparedStatement ps = c.prepareStatement(
                        "select qty, version from stock where id = 1");
                     ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    q = rs.getInt(1);
                    v = rs.getInt(2);
                }
                if (q <= 0) return false;
                try (PreparedStatement ps = c.prepareStatement(
                        "update stock set qty = qty - 1, version = version + 1 "
                                + "where id = 1 and version = ?")) {
                    ps.setInt(1, v);
                    if (ps.executeUpdate() == 1) return true;
                }
            }
            return false;
        }
    }

    /** 悲观锁：不重试，但所有线程排队等同一行 */
    static boolean forUpdate() throws Exception {
        try (Connection c = ds.getConnection()) {
            c.setAutoCommit(false);
            try {
                int q;
                try (PreparedStatement ps = c.prepareStatement(
                        "select qty from stock where id = 1 for update");
                     ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    q = rs.getInt(1);
                }
                if (q <= 0) {
                    c.rollback();
                    return false;
                }
                try (PreparedStatement ps = c.prepareStatement(
                        "update stock set qty = qty - 1 where id = 1")) {
                    ps.executeUpdate();
                }
                c.commit();
                return true;
            } catch (Exception e) {
                c.rollback();
                throw e;
            }
        }
    }
}
