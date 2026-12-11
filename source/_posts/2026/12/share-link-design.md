---
title: 分享链接接口设计：token、越权、次数上限、幂等，每一道都跑出数字
date: 2026-12-11 13:25:00
description: 分享链接的四个配置，在服务端是四道会漏的约束。12 位 token 在 5M 样本 0 碰撞，8 位在 1000 万条时有 20.47% 概率至少撞一次；1000 万有效链接、1 万次/秒随机枚举，8 位 36 分钟就能撞到一条，12 位要 1023 年。100 并发打 50 次上限：条件 UPDATE 放行 50、计数 50；先查再写放行 100、计数只走到 1。50 个同 requestId 请求：Redis SETNX 只放 1 个，DB 唯一索引在 Redis key 丢失后仍只留 1 条。bcrypt cost 10 验证 50.5ms，4 位密码离线单线程 7 天可穷举，必须限流。
categories:
  - 技术
tags:
  - 接口设计
  - 幂等
cover: /img/2026/12/share-link-design.jpg
---

> 「分享链接」看起来只是把文件 ID 包一层：给个有效期、可选密码、可选次数、是否允许下载。但把这四个配置翻译成服务端约束时，每一道都会漏：别人可以拿你的 `fileId` 替你建链接；自增 ID 可以被顺序枚举；次数上限在并发下能被绕过；用户手抖点两次会建出两条链接。
>
> 这篇不写「标准答案」，而是把后三道约束各跑一组实验：token 用 4/8/12 位样本验证生日碰撞，再算 1000 万条有效链接的枚举面；访问上限用 100 个并发连接打同一条记录；幂等用 50 个并发请求打同一个 `requestId`，并模拟 Redis key 丢失。环境是 WSL2、16 逻辑核、MySQL 8.4.13（Docker）、Redis 8.12.2（Docker）、Python 3.12 + bcrypt 5.1.0。**所有数字都来自本机原始输出，脚本和日志在文末。**

## 1. 结论先行

| 约束 | 常见写法 | 实测/后果 | 本文做法 |
| --- | --- | --- | --- |
| 越权 | 只校验 `fileId` 非空 | 用户 A 拿到 B 的 `fileId` 就能给 B 的文件建分享 | 查询带 `owner_user_id`，0 行统一返回 404 |
| token | 自增 ID / 8 位随机 | 1000 万条 8 位 token 至少撞一次的概率 **20.47%**；1000 万有效链接、1 万次/秒枚举，**36 分钟**命中一条 | 12 位 Base64url（72 bit）+ 唯一索引，库里只存 SHA-256 |
| 次数上限 | 先查 `current` 再判断、再更新 | 100 并发、上限 50：**放行 100 次，计数只走到 1** | 单条条件 `UPDATE`：**50 放行、50 计数** |
| 幂等 | 只靠 Redis `SETNX` | Redis key 丢失后，同一个 `requestId` 建出 **2 条** | Redis 快路径 + DB 唯一索引兜底：50 并发只留 **1 条** |
| 密码 | 明文 / 不限尝试 | 4 位字母数字只有 1477 万种；bcrypt cost 10 单线程 **7 天**穷举完 | bcrypt cost 10 + 5 次/分钟限流；验证一次发短期 cookie |

一句话：**有效期、密码、次数、下载权限不是四个字段，是四个必须在服务端闭环的约束；注解只校验形状，不校验归属和并发。**

## 2. 接口：注解管形状，服务端管事实

### 2.1 DTO 与校验

```java
import jakarta.validation.constraints.*;
import java.time.Instant;

public class CreateShareLinkReq {

    @NotNull(message = "fileId 不能为空")
    @Positive(message = "fileId 非法")
    private Long fileId;

    @NotNull(message = "startTime 不能为空")
    private Instant startTime;

    @NotNull(message = "endTime 不能为空")
    @Future(message = "endTime 必须晚于当前时间")
    private Instant endTime;

    @Size(min = 4, max = 8, message = "密码长度必须为 4~8 位")
    @Pattern(regexp = "^[A-Za-z0-9]+$", message = "密码只能是字母或数字")
    private String accessPassword;

    @Positive(message = "maxVisitCount 必须大于 0")
    @Max(value = 1_000_000, message = "maxVisitCount 过大")
    private Integer maxVisitCount;

    @NotNull(message = "allowDownload 不能为空")
    private Boolean allowDownload;

    @AssertTrue(message = "endTime 必须晚于 startTime")
    public boolean isTimeRangeValid() {
        if (startTime == null || endTime == null) {
            return true;
        }
        return endTime.isAfter(startTime);
    }

    // getter / setter 省略
}
```

几个刻意的选择：

- **用 `Instant` 而不是 `LocalDateTime`**：链接有效期是一个绝对时刻，不是「某个时区的墙上时间」。接口收 `2026-12-11T10:00:00Z`，库里存 UTC，比较时用数据库时钟。
- **`startTime` 不要求未来**：允许立即生效（等于现在）或补录一个过去的时间；只有 `endTime` 必须晚于现在。`@Future` 只保证「晚于现在」，不保证「晚于 `startTime`」，所以还要 `@AssertTrue` 做跨字段校验。
- **`maxVisitCount` 为空表示不限次数**，但给一个 `@Max(1_000_000)` 的护栏，避免有人传 `Integer.MAX_VALUE` 把计数列打爆。
- **`allowDownload` 必填**：不要用默认值替用户做「允许下载」的决定。
- **幂等键不放 body**：它是协议层字段，用请求头 `Idempotency-Key`，由前端在打开「生成分享」弹窗时生成一次、重试时复用。

### 2.2 注解之外，服务端还要做什么

| 字段 | 注解能保证 | 服务端必须补的 |
| --- | --- | --- |
| `fileId` | 非空、正数 | 查库：文件存在、未删除、**属于当前登录用户** |
| `startTime` / `endTime` | 非空、`end > start`、`end` 在未来 | 访问时在 SQL 里再判一次；以数据库时钟为准 |
| `accessPassword` | 4~8 位字母数字 | 空串转 null；BCrypt 哈希；绝不回显明文 |
| `maxVisitCount` | 正数、上限 | 原子计数；`NULL` 分支要单独处理 |
| `allowDownload` | 非空 | 预览/下载接口各自强制校验，不能只靠前端 |

最关键的一条：**`fileId` 是正数，只能证明它长得像 ID，不能证明它是你的文件。** 归属校验必须进 SQL，见下一节。

## 3. 表结构：两张新表、三个一对多

### 3.1 `share_link`

```sql
CREATE TABLE share_link (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    share_token_hash     BINARY(32)      NOT NULL COMMENT 'SHA-256(token)',
    file_id              BIGINT UNSIGNED NOT NULL,
    creator_user_id      BIGINT UNSIGNED NOT NULL,
    request_id           VARCHAR(64)     NOT NULL COMMENT '客户端幂等键',
    start_time           DATETIME(3)     NOT NULL COMMENT 'UTC',
    end_time             DATETIME(3)     NOT NULL COMMENT 'UTC',
    access_password_hash VARCHAR(100)    NULL COMMENT 'BCrypt',
    max_visit_count      INT UNSIGNED    NULL COMMENT 'NULL 表示不限',
    current_visit_count  INT UNSIGNED    NOT NULL DEFAULT 0,
    allow_download       TINYINT(1)      NOT NULL DEFAULT 0,
    status               TINYINT         NOT NULL DEFAULT 0 COMMENT '0 有效 1 撤销',
    created_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uk_token (share_token_hash),
    UNIQUE KEY uk_creator_request (creator_user_id, request_id),
    KEY idx_creator_created (creator_user_id, created_at),
    KEY idx_file (file_id),
    KEY idx_status_end (status, end_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

连接统一设 `time_zone = '+00:00'`，`DATETIME(3)` 里存 UTC，展示时再按用户时区转。

设计点：

1. **库里不存 token 明文，存 SHA-256**：访问时把 URL 里的 token 哈希后按 `uk_token` 查。数据库备份泄露时，攻击者拿到的是 32 字节哈希，不是可直接使用的链接。代价是「再次展示同一条链接」需要额外存储，见幂等一节。
2. **`uk_creator_request` 是幂等的最终保证**：同一个用户 + 同一个 `requestId` 只能有一行。Redis 只是快路径，丢了也不影响正确性。
3. **`status` 只管人工撤销**：过期由 `end_time` 判断，耗尽由 `current_visit_count >= max_visit_count` 判断。不要用定时任务把 `status` 改来改去，状态会和真实时间/计数漂移。
4. **`current_visit_count` 用 `INT UNSIGNED`**：上限 42.9 亿次；如果链接可能被长期高频访问且不设上限，用 `BIGINT`，否则计数会绕回。
5. **索引按查询路径建**：`uk_token` 是访问路径；`uk_creator_request` 是幂等路径；`idx_creator_created` 支撑「我的分享」按时间倒序；`idx_file` 支撑「这个文件被分享过几次」和删除清理；`idx_status_end` 给撤销/清理扫描用。索引不是越多越好，这五条各自对应一条真实 SQL。

### 3.2 `share_visit_log`

```sql
CREATE TABLE share_visit_log (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    share_id        BIGINT UNSIGNED NOT NULL,
    visitor_user_id BIGINT UNSIGNED NULL,
    visitor_ip      VARBINARY(16)   NULL COMMENT 'INET6_ATON',
    action          TINYINT         NOT NULL COMMENT '1 预览 2 下载 3 密码错误',
    visited_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_share_time (share_id, visited_at),
    KEY idx_time (visited_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

访问日志用于统计和审计，不要在分享访问的主链路里同步写：一次下载可能拆成多个 Range 请求，同步写会把日志表变成瓶颈。用消息队列/本地批量缓冲异步落库，并给它定保留期——**分享主表还没爆，访问日志先爆**是常见事故。按月分区时，主键要带上分区列（`PRIMARY KEY (id, visited_at)`），否则 MySQL 不允许分区。

### 3.3 关系

```
user (1) ──────< share_link (N)        share_link.creator_user_id → user.id
file (1) ──────< share_link (N)        share_link.file_id → file.id
share_link (1) ─< share_visit_log (N)  share_visit_log.share_id → share_link.id
```

三个都是**一对多**：一个用户建多条分享，一个文件被分享多次，一条链接被访问多次。这里没有多对多——需求是「一个分享对应一个文件」。如果以后支持「一次分享多个文件」，才需要 `share_link_file` 中间表，现在别提前加。

## 4. 越权：`fileId` 不能自证归属

用户 A 能不能给用户 B 的文件建分享？**不能**。但服务端如果不查归属，A 只要拿到 B 的 `fileId` 就能建——这叫水平越权（IDOR）。

```java
@Transactional
public ShareLink create(long currentUserId, CreateShareLinkReq req, String idempotencyKey) {
    FileMeta file = fileMapper.selectOwned(req.getFileId(), currentUserId);
    if (file == null) {
        // 不区分「不存在」和「不是你的」，避免攻击者用 403/404 探测文件是否存在
        throw new NotFoundException("文件不存在");
    }
    // 后续：生成 token、写 share_link
}
```

对应 SQL 把归属写进 `WHERE`，而不是先查再判断：

```sql
SELECT id, owner_user_id, status
FROM file
WHERE id = ? AND owner_user_id = ? AND deleted = 0;
```

要点：

- **当前用户 ID 从登录态解析**（Token/Session），绝不接受请求体里的 `creatorUserId`。
- **归属校验和存在性校验合并成一次查询**，减少「查完到插入之间文件被转移」的 TOCTOU 窗口；需要更强保证时对文件行加共享锁。
- **不存在与无权限统一返回 404**：403 会告诉攻击者「这个 ID 真实存在，只是不属于你」。
- 文件被删除、被封禁、用户被禁用时，创建分享也要拒绝；分享不能绕过文件本身的 ACL。团队空间的文件要查成员权限，不能只看 `owner_user_id`。
- 服务端记一条审计日志（谁试图给哪个文件建分享），但不要在响应里泄露归属信息。

## 5. token：12 位、随机、不可枚举

### 5.1 为什么不能用自增 ID

自增 ID 有三个问题，按严重程度排：

1. **可枚举**：`/s/1`、`/s/2` 挨个试，能遍历所有分享；如果分享页还有预览，等于把私密文件批量暴露。
2. **泄露业务量**：ID 大小直接告诉外界「你们一共建了多少分享」。
3. **易被爬**：顺序可预测，攻击成本几乎为零。

随机 token 的防御力可以用「枚举面」量化。假设站内有 1000 万条有效链接，攻击者每秒随机尝试 1 万次：

| token 长度 | 空间（Base62） | 每次命中率 | 每秒命中 | 首次命中耗时 |
| --- | --- | --- | --- | --- |
| 8 位 | 2.183e14 | 4.58e-8 | 4.58e-4 | **2183 秒（约 36 分钟）** |
| 10 位 | 8.393e17 | 1.19e-11 | 1.19e-7 | 8.39e6 秒（约 97 天） |
| 12 位 | 3.226e21 | 3.10e-15 | 3.10e-11 | 3.23e10 秒（约 **1023 年**） |

注意这不是「猜中某一条指定链接」的时间，而是「在这 1000 万条里撞到任意一条」的时间。8 位 token 在脚本面前只够撑半小时；限流能拖慢单 IP，但分布式 IP 池绕得开。**长度是第一道防线，限流是第二道。**

### 5.2 碰撞：唯一索引兜底，但别把空间做小

生日问题的期望碰撞数约为 `n(n-1) / (2 × 62^L)`。实测用 4 位 token 验证公式（样本足够大，碰撞必然发生），再外推 8/12 位：

| 长度 | 样本 | 实测碰撞 | 期望碰撞 | 至少撞一次的概率 |
| --- | --- | --- | --- | --- |
| 4 位 | 100 万 | 32,721 | 33,087 | 100% |
| 4 位 | 500 万 | 757,350 | 758,085 | 100% |
| 8 位 | 500 万 | 0 | 0.057 | 5.6% |
| 12 位 | 500 万 | 0 | 0.000 | ≈0% |

4 位的实测和公式都在 1.1% 以内，说明模型可信；表中的概率按公式算，碰撞数是实测。把它套到 8/12 位：

| 长度 | 100 万条 | 1000 万条 | 1 亿条 |
| --- | --- | --- | --- |
| 8 位 | 0.2287% | **20.4672%** | 100%（期望 22.9 次） |
| 12 位 | ≈0% | ≈0% | 0.0002%（期望 0.00015 次） |

碰撞本身不是灾难：`uk_token` 会让插入失败，应用重试一次即可。它真正说明的是**空间不够大**——8 位 token 在 1000 万条规模下已经有五分之一的概率撞一次，而同样的空间面对枚举只要 36 分钟。

### 5.3 生成：`SecureRandom` + Base64url，12 字符正好 72 bit

```java
import java.security.SecureRandom;
import java.util.Base64;

private static final SecureRandom RANDOM = new SecureRandom();

static String newToken() {
    byte[] bytes = new byte[9];
    RANDOM.nextBytes(bytes);
    // 9 字节 = 72 bit；Base64url 每 3 字节编 4 字符，正好 12 字符、无填充
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
}
```

为什么用 Base64url 而不是 Base62：

- 9 字节按 Base64 编码是 **12 字符整**，每一位都是 6 bit，总共 72 bit，没有取模偏置，也不需要拒绝采样。
- Base62 的 12 位只有 `log2(62^12) ≈ 71.45` bit；用 9 字节直接取模到 12 位还会引入偏置，要均匀就得拒绝采样。上面的碰撞表按 Base62 算，是更保守的下界。
- Base64url 的 `-`、`_` 在 URL 路径里是安全字符；分享链接是点击打开的，不需要人工输入，大小写混合不是问题。

不要用 `Random`、`Math.random()`、时间戳、UUID v1。UUID v4 有 122 bit，但 36 个字符太长；真要用 UUID，转成 Base64url 是 22 字符。

### 5.4 存储与重试

```java
static byte[] tokenHash(String token) {
    try {
        return MessageDigest.getInstance("SHA-256")
                .digest(token.getBytes(StandardCharsets.US_ASCII));
    } catch (NoSuchAlgorithmException e) {
        throw new IllegalStateException("JVM 缺少 SHA-256", e);
    }
}
```

插入时写 `tokenHash(token)`，唯一索引冲突就重试（12 位在 1 亿条规模下期望碰撞 0.00015 次，重试几乎不会发生）：

```java
for (int attempt = 0; attempt < 3; attempt++) {
    String token = newToken();
    try {
        shareMapper.insert(..., tokenHash(token));
        return token;
    } catch (DuplicateKeyException e) {
        // token 碰撞，换一个；三次都撞说明随机源有问题，直接失败
    }
}
throw new IllegalStateException("token 生成失败");
```

**只存哈希的代价**：创建成功后无法再次展示同一条链接。如果产品要求「我的分享」里能复制链接，就得把 token 加密存库（KMS）或在幂等缓存里短期保存明文。这个取舍和下一节的「重复请求返回同一结果」直接冲突，必须一起设计。

### 5.5 URL 本身的泄漏面

token 在 URL 路径里，会出现在这些地方：浏览器历史、访问日志、Referer、聊天软件预览、监控埋点。对应措施：

- 分享页返回 `Referrer-Policy: no-referrer`，别把完整 URL 带给第三方图片/脚本。
- `Cache-Control: no-store`，避免共享设备/代理缓存。
- 访问日志只记 `share_id`，不记原始 token；埋点里也不带。
- 分享页不要引用来路不明的第三方脚本；预览图走自己的域名。
- 下载不要直接暴露对象存储的原始 URL；用短时效签名 URL，或服务端代理。

## 6. 密码与下载：哈希只防库泄露，限流才防在线爆破

### 6.1 bcrypt 的成本

需求允许 4~8 位字母数字。4 位的空间是 `62^4 = 14,776,336`。实测 bcrypt：

| cost | verify 中位数 | 单核吞吐 | 16 核吞吐 | 4 位离线单线程穷举 |
| --- | --- | --- | --- | --- |
| 10 | 50.5 ms | 19.8 次/秒 | 317 次/秒 | 0.02 年（约 7.4 天） |
| 12 | 196.2 ms | 5.1 次/秒 | 82 次/秒 | 0.09 年（约 33 天） |

两个结论：

1. **哈希成本挡不住 4 位密码的离线穷举**。cost 从 10 提到 12，穷举时间只从 7 天变 33 天，GPU 还会再快几个数量级。4 位密码一旦库泄露，基本等于明文。能改需求就把下限提到 8 位（`62^8 ≈ 2.18 × 10^14`）；不能改，就必须接受「库泄露即失守」，并把限流做到位。
2. **cost 12 会把在线验证变成 DoS 面**。196ms 一次，单核 5 次/秒；一条热门分享被脚本刷密码，16 核也只够 82 次/秒。cost 10 的 50ms 已经够慢，配合限流更现实。

### 6.2 限流与「验证一次」

4 位密码的在线爆破时间：

| 限流 | 穷举 1477 万种需要 |
| --- | --- |
| 5 次/分钟 | 5.62 年 |
| 100 次/分钟 | 0.28 年（约 102 天） |

所以密码校验必须**先查限流，再跑 bcrypt**，否则攻击者用错误密码就能把 CPU 打满。限流键至少两层：`share:pwd:{shareId}:{ip}` 和 `share:pwd:{shareId}` 全局；超过返回 429，不要返回「密码错误」和「被限流」的细粒度差异。

另一个容易忽略的成本：**不要每个请求都验一次密码**。一个分享页有 20 个静态资源，如果每个都跑 bcrypt，cost 10 就是 20 × 50ms = 1 秒。正确做法是密码校验通过后，发一个短期、HttpOnly、绑定 `share_id` 的签名 cookie（例如 30 分钟），后续请求验 cookie，不验密码。密码只在 `POST /s/{token}/unlock` 的 body 里出现一次，永远不进 URL、不进日志。

```java
// 校验通过后：签名 cookie 里放 shareId + 过期时间，服务端 HMAC 防篡改
String payload = shareId + "." + expiresAt;
String cookie = payload + "." + hmacSha256(serverKey, payload);
```

### 6.3 下载权限必须在服务端

`allowDownload=false` 时，预览接口只能返回转码/缩略图/文本片段，**不能把原始文件 URL 或对象存储 key 返回给前端**。允许下载时，也不要直接暴露长期有效的对象存储地址：

- 服务端校验 `allow_download`、有效期、次数、密码 cookie；
- 生成 60 秒有效的签名 URL，或由服务端流式代理；
- `Content-Disposition` 控制文件名，避免浏览器直接渲染；
- 记录下载日志（异步）。

只在前端隐藏「下载」按钮不算权限控制。

## 7. 次数上限：一条条件 UPDATE，别先查再写

### 7.1 三种写法，100 并发打 50 次上限

实验：MySQL 单行记录，`max_visit_count = 50`，100 个并发连接同时访问。`check` 模式用 Barrier 让 100 个线程先读到同一个旧值，把「读-判-写」的窗口拉开到可稳定观测；生产窗口更窄，但竞态一样存在。

| 写法 | 判定放行 | 实际更新 | 最终计数 | 上限 |
| --- | --- | --- | --- | --- |
| 条件 UPDATE | **50** | 50 | **50** | 50 |
| 先查再写 | **100** | 1 | **1** | 50 |
| 无条件自增 | 100 | 100 | **100** | 50 |

「先查再写」的结果最值得警惕：**100 次访问全部被放行，但计数器只走到 1**。因为 100 个线程都读到了 0、都判断「还没到上限」、都用旧值回写 1。它比「计数超到 100」更隐蔽——监控上看计数只有 1，实际上限早就被击穿了。

### 7.2 正确写法

```sql
UPDATE share_link
SET current_visit_count = current_visit_count + 1
WHERE id = ?
  AND status = 0
  AND UTC_TIMESTAMP(3) >= start_time
  AND UTC_TIMESTAMP(3) < end_time
  AND (max_visit_count IS NULL OR current_visit_count < max_visit_count);
```

- 受影响行数为 1：放行；为 0：已撤销/未开始/已过期/已耗尽，返回 410。
- **`UPDATE` 是当前读**：InnoDB 锁住行后，在最新提交的版本上重新判断 `WHERE`。100 个并发会被行锁串行化，前 50 个把计数推到 50，后 50 个条件不成立——所以实测正好 50/50。
- **`max_visit_count IS NULL` 必须单独分支**：SQL 里 `current < NULL` 结果是 `NULL`，不是 true。漏掉这个 `IS NULL OR`，不限次数的链接会一次都访问不了。
- **时间条件也放进同一条 SQL**：应用层校验完到执行更新之间，链接可能刚好过期；以数据库时钟为准，避免应用与 DB 时钟偏差。
- 密码校验在计数之前：密码错误不应该消耗次数；`allowDownload` 也在计数前判断，避免「不允许下载的请求」把预览次数吃掉。

### 7.3 「次数」到底怎么算

这是需求里最容易含糊的地方，必须在接口文档里写死：

- **按访问会话计数，不按 HTTP 请求计数**。视频下载会拆成多个 Range 请求，按请求计数会瞬间耗尽；用密码 cookie/visit id 标记一次访问。
- **只统计成功访问**：密码错误、已过期、无权限、爬虫 HEAD、浏览器预取都不算。
- **预览和下载是否都算**：需求说「访问次数」，通常两者都算；如果只想限制下载，另设 `max_download_count`。不要用一个字段表达两种语义。
- **到上限后返回 410**，不要返回 500；如果担心暴露链接存在性，统一 404，但 token 本身已经是秘密，410 对用户体验更好。
- **不需要定时任务翻状态**：读时用 `current >= max` 判断即可。定时任务只会制造「计数已到、状态还没翻」的窗口。

## 8. 幂等：Redis 是快路径，数据库唯一索引才是底线

### 8.1 50 个并发、同一个 `requestId`

| 方案 | 创建成功 | 表内行数 | Redis key 丢失后重放 |
| --- | --- | --- | --- |
| Redis SETNX | 1/50 | — | **2 条**（第二次又赢） |
| DB 普通索引 | 50/50 | 50 | 2 条 |
| DB 唯一索引 | 1/50 | **1** | **1 条**（第二次 1062，回查已有行） |

Redis `SETNX` 本身能把并发收敛到 1 个赢家（实测 1/50；实验里 TTL 设 600s 方便观察，生产用 30s），但它不是正确性保证：**key 会被淘汰、Redis 会重启、主从切换会丢**。你可以在自己的 `redis-memory` 实验里看到 `volatile-*` 策略在无 TTL 键上一条都不淘汰——幂等 key 恰好有 TTL，反而最容易被淘汰。正确性必须落在数据库唯一索引上，Redis 只负责减少 DB 压力。

### 8.2 协议

1. 前端在打开弹窗时生成一个 UUID，作为 `Idempotency-Key` 请求头；**重试必须复用同一个值**，不能每次点击重新生成。
2. 服务端 key 按用户隔离：`share:idem:{userId}:{sha256(idempotencyKey)}`。不隔离的话，B 可以重放 A 的 key，拿到 A 的链接或把 A 的请求顶掉。
3. `SET NX EX 30` 写 `processing`；赢家创建 DB 行，输家读状态。
4. **DB 唯一索引 `(creator_user_id, request_id)` 是最终锁**：赢家插入时如果撞上 1062，说明之前已经创建过（Redis 丢了），回查已有行返回。
5. 创建成功把响应缓存 24 小时；失败（校验/DB 异常）**立刻删掉 processing key**，让用户能马上重试。
6. 同一个 key 但请求参数不同：存一份请求体哈希，不一致返回 422，别把「幂等」做成「改参数也返回旧结果」。

```java
String key = "share:idem:" + userId + ":" + sha256(idempotencyKey);
Boolean first = redis.opsForValue()
        .setIfAbsent(key, "processing", Duration.ofSeconds(30));
if (Boolean.TRUE.equals(first)) {
    try {
        // DB 唯一索引兜底
        ShareLink link = createInDb(userId, req, idempotencyKey);
        redis.opsForValue().set(key, json(link), Duration.ofHours(24));
        return link;
    } catch (RuntimeException e) {
        redis.delete(key); // 失败不留下 10 分钟的“处理中”
        throw e;
    }
}
// 输家：processing -> 409/202；已有结果 -> 200 返回同一份
```

**processing 的 TTL 不要设 10 分钟**。这个接口的正常耗时是毫秒级，30 秒足够；10 分钟只会让一次失败把用户锁死十分钟。真出现长耗时，用心跳续期，而不是把 TTL 放大。

### 8.3 第二次请求返回什么

| 场景 | 状态码 | 响应 |
| --- | --- | --- |
| 第一次成功 | 201 Created | 链接信息 + `Location` |
| 重试，第一次已完成 | 200 OK | **与第一次一致**的链接信息 |
| 重试，第一次还在处理 | 409 Conflict（或 202） | `Retry-After: 1`，让客户端稍后再试 |
| 同 key、参数不同 | 422 | 明确告诉客户端 key 复用错误 |
| 第一次失败 | 5xx | key 已删除，客户端可重试 |

**「处理中」不能是最终答案**：短暂等待/轮询后，要么返回第一次的结果，要么让客户端重试；否则幂等接口在并发重试下永远返回错误，等于没做幂等。

### 8.4 只存 token 哈希与「返回同一结果」的矛盾

如果库里只存 `share_token_hash`，第一次响应之后服务端再也拼不出原 token；第二次请求就无法返回「与第一次一致」的 body。三种解法：

1. **幂等窗口内缓存明文 token**（Redis 24 小时）：实现简单，但 Redis 里多了一份可直接使用的凭证，必须限制访问、开 TLS/ACL。
2. **token 加密存库**（KMS 信封加密）：可随时回显，库泄露也拿不到明文；成本和密钥管理更高。
3. **只存哈希，重试返回元数据 + 提示「链接已创建」**：不严格幂等，但最安全；需要前端自己保存第一次拿到的链接。

没有免费选项。我的默认选择是 2（需要回显时）或 1（只保证 24 小时内重试一致），并在文档里写清楚。

## 9. 上线前 checklist

1. `fileId` 的归属校验写进 SQL，非本人/不存在统一 404。
2. token 至少 12 位、CSPRNG、URL 安全字符；库里存 SHA-256，唯一索引 + 冲突重试。
3. 分享页 `Referrer-Policy: no-referrer`、`Cache-Control: no-store`，日志不记 token。
4. 密码 BCrypt cost 10（或按机器压测调），先限流再校验；验证通过发短期 HttpOnly cookie。
5. `allowDownload` 在服务端强制；下载用短时效签名 URL 或代理，不暴露原始对象地址。
6. 次数上限用单条条件 `UPDATE`，时间/状态/`max IS NULL` 全部进 `WHERE`。
7. 明确「一次访问」的粒度：会话，不是 HTTP 请求；只统计成功访问。
8. 幂等键用 `Idempotency-Key` 头、按用户隔离、重试复用；DB 唯一索引兜底。
9. processing TTL 30 秒、结果 TTL 24 小时、失败删 key；同 key 不同参数 422。
10. 监控：410/429 比例、token 冲突重试、bcrypt p99、幂等命中率、Redis/DB 不一致。

## 10. 参考

- 实验代码与原始输出：[labs/share-link-design](https://github.com/dre4m1nd/dre4m1nd.github.io/tree/main/labs/share-link-design)
- OWASP：[Insecure Direct Object Reference Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html)
- MDN：[Referrer-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Referrer-Policy)
- Redis：[SETNX / SET with NX](https://redis.io/docs/latest/commands/set/)
- bcrypt 原始论文：[A Future-Adaptable Password Scheme](https://www.usenix.org/legacy/events/usenix99/provos/provos.pdf)
- 本站：[Redis 内存淘汰实测：volatile-* 在无 TTL 键上静默失效](/2026/12/redis-memory/)
- 本站：[一次搞懂 Redis 缓存：穿透、击穿、雪崩、一致性](/2026/12/redis-cache-pitfalls/)
