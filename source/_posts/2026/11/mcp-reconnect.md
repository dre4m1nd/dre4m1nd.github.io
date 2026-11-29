---
title: "MCP 断线重连实测：会话只是服务端内存里的一个 UUID"
slug: mcp-reconnect
date: 2026-11-29 11:07:14
description: "用 Streamable HTTP 跑了一遍会话生命周期：建立会话返回 200 并带 Mcp-Session-Id，后续通知 202；断开 TCP 后用同一个 id 重连，计数器从 2 接着数到 3；DELETE 终止后再连，connect() 不报错，第一次请求才 404；伪造的 id 也一样；无状态模式下没有会话头，每次调用都是新实例，计数器永远停在 1。"
categories:
  - 技术
tags:
  - MCP
cover: /img/2026/11/mcp-reconnect.jpg
---

> [传输层那篇](/2026/11/mcp-transports/)只讲到「三种传输怎么选」，[客户端那篇](/2026/11/mcp-client/)只讲到「同一个 Client 不能重连」。真正上线才会遇到的问题在这里：**会话到底存在哪、断线之后还在不在、服务端重启后会怎样。**
>
> 这篇把 Streamable HTTP 的会话生命周期拆开测：建立、断开、重连、终止，以及两个客户端同时连、无状态模式。所有结论都对应服务端的原始日志（状态码 + 会话 id）。
>
> 环境：Node.js 24.19.0，`@modelcontextprotocol/sdk` 1.32.2，`StreamableHTTPServerTransport` + `StreamableHTTPClientTransport`，本地 `127.0.0.1:3939`。

## 1. 结论先行

| 场景 | 实测结果 |
| --- | --- |
| 建立会话 | `POST` 返回 **200**，响应头带 `Mcp-Session-Id` |
| 后续请求 | `POST` 返回 **202**（通知类，无响应体） |
| 长连接通道 | `GET /mcp` 返回 **200**，走 SSE |
| 断开 TCP 后带旧 id 重连 | **成功**，会话状态还在（计数器 1,2 → 3） |
| `DELETE` 终止会话 | 返回 **200**，服务端从内存删表 |
| 终止后再连 | `connect()` **不报错**，第一次请求 **404 `Session not found`** |
| 伪造一个不存在的 id | 同上：握手静默通过，首次请求 404 |
| 两个客户端两个会话 | 互相独立，各自计数器从 1 开始 |
| 无状态模式 | 没有会话头；每次请求都是新实例，计数器永远是 1 |

一句话：**有状态模式下，会话就是服务端进程内存里 `Map<uuid, transport>` 的一条记录。** TCP 断了它还在，进程没了它就没了。

## 2. 实验怎么搭的

服务端是一个最小的 Streamable HTTP 实现：初始化请求（没有 `Mcp-Session-Id`）时新建 `StreamableHTTPServerTransport`，`sessionIdGenerator` 生成 UUID，`onsessioninitialized` 里把 transport 存进 Map；之后所有带 id 的请求都从这个 Map 里取。

```js
transport = new StreamableHTTPServerTransport({
  sessionIdGenerator: mode === "stateful" ? () => randomUUID() : undefined,
  onsessioninitialized: (id) => { transports.set(id, transport); },
});
transport.onclose = () => { transports.delete(transport.sessionId); };
```

工具只有一个 `bump`：每次调用把会话内的计数器 +1 并返回当前值。**计数器就是「会话状态还在不在」的直接证据。**

## 3. 会话是怎么建立的

```text
[http +2055ms] <- POST /mcp sid=-
[http +2069ms] 新会话建立 f7e8deb1-4ea2-437a-b7d7-0937ce539cf5（第 1 个）
[http +2073ms] -> 200 POST sid=-
[http +2094ms] <- POST /mcp sid=f7e8deb1-...（notifications/initialized）
[http +2096ms] -> 202 POST sid=f7e8deb1-...
[http +2100ms] <- GET /mcp sid=f7e8deb1-...
[http +2100ms] -> 200 GET sid=f7e8deb1-...
```

三件事同时发生：

1. **初始化请求没有会话头**，服务端现造一个，用 `Mcp-Session-Id` 响应头返回。
2. **后续通知走 `202`**（已接收、无内容），不是 200。
3. **`GET /mcp` 被打开成 SSE 流**，用于服务端主动推送。

客户端拿到 id 之后，每个请求都自动带上它。这个 id 是**唯一的身份凭据**，没有 token、没有签名。

## 4. 断线不等于掉会话

先建会话，`bump` 两次（1、2），然后直接 `transport.close()` 断掉连接，再用**同一个 sessionId** 新建一个 transport 重连：

```text
===== 2. 断开连接后用同一个 sessionId 重连 =====
重连后 sessionId = f7e8deb1-4ea2-437a-b7d7-0937ce539cf5
续用旧会话 bump -> count=3 session=f7e8deb1-4ea2-437a-b7d7-0937ce539cf5
```

**计数器从 2 接到 3。** 说明服务端那条会话记录没被清理——`transport.close()` 只是客户端关了连接，服务端的 `onclose` 没被触发（会话仍然在 Map 里）。

这对部署很关键：**客户端可以断线重连，不必重建会话**，只要它记住了那个 UUID。反过来，如果服务端进程重启，这个 Map 就空了，所有 id 一起失效。

## 5. 终止之后：connect 不报错，第一次请求才 404

调 `terminateSession()` 会发一个 `DELETE`：

```text
[http +2121ms] <- DELETE /mcp sid=f7e8deb1-...
[http +2121ms] 会话关闭 f7e8deb1-...（剩余 0）
[http +2122ms] -> 200 DELETE sid=f7e8deb1-...
```

之后再拿同一个 id 去连：

```text
===== 3. terminateSession() 之后再用同一个 id =====
DELETE 会话成功
终止后 connect() 成功，sessionId = f7e8deb1-4ea2-437a-b7d7-0937ce539cf5
终止后第一次调用失败： StreamableHTTPError code=404
  message=Streamable HTTP error: Error POSTing to endpoint:
  {"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"Session not found"}}
```

**`connect()` 成功了。** 原因很具体：客户端带 `sessionId` 构造 transport 时，认定「这个会话已经初始化过」，**不会再发 initialize**，本地直接返回成功。真正的失败推迟到第一个请求——服务端查不到 id，返回 404，报错信息是 `-32001 Session not found`。

伪造一个 id 的结果一模一样：

```text
伪造 id connect() 成功，sessionId = 00000000-0000-4000-8000-000000000000
伪造 id 第一次调用失败： StreamableHTTPError code=404 ... Session not found
```

**结论：不能用 `connect()` 成功判断会话可用。** 校验点必须放在第一次实际请求上，或者启动时主动发一个 `tools/list` 探活。

## 6. 多客户端：会话之间互相独立

```text
d1 sid = a2e559fe-...
d2 sid = 7f17267a-...
d1.bump -> count=1
d1.bump -> count=2
d2.bump -> count=1
```

两个会话各自一份计数器，互不影响——因为每个会话在服务端是**独立的 `McpServer` 实例 + 独立的 transport**。共享状态必须显式做（数据库、Redis），不会因为你连在同一个进程里就自动共享。

## 7. 无状态模式：没有会话，状态全丢

把 `sessionIdGenerator` 设为 `undefined`，服务端就是无状态的：

```text
===== 无状态服务端：没有 Mcp-Session-Id =====
a.sessionId = undefined
a.bump -> count=1
a.bump -> count=1      ← 第二次还是 1
b.sessionId = undefined
b.bump -> count=1
```

服务端日志里每个请求都是 `sid=-`：

```text
[http +2024ms] <- POST /mcp sid=-
[http +2034ms] <- POST /mcp sid=-
[http +2056ms] <- POST /mcp sid=-
```

每次请求都新建一个 transport 和一个 `McpServer`，计数器从 0 开始——所以永远读到 1。**这不是 bug，是无状态的定义：请求之间不保留任何东西。**

无状态模式适合什么？只暴露纯函数式工具（查文档、算数、读一个 URL），且能横向扩容的部署。带会话的工具（分页游标、多步任务、订阅）都不能放在这里。

## 8. 部署含义

| 现象 | 线上后果 | 处理 |
| --- | --- | --- |
| 会话存在进程内存 | 服务端重启 → 所有客户端 404 | 客户端要能识别 404 并**重建会话**，而不是无限重试旧 id |
| 多实例部署 | 请求打到另一台 → 404 | 粘性会话（按 `Mcp-Session-Id` 哈希）或把会话外置 |
| 会话 id 无签名 | 任何人都能伪造，服务端只认 Map 里有没有 | 公网部署必须加鉴权（传输层 token），不能靠 id 保密 |
| 无状态模式 | 状态丢失 | 只用于无状态工具 |
| 客户端缓存了旧 id | `connect()` 静默成功，首个请求 404 | 探活：连接后先 `tools/list` |

## 9. 常见坑

- **用 `connect()` 是否成功判断会话有效。** 带 `sessionId` 时客户端跳过 initialize，永远「成功」。
- **把 404 当网络错误重试。** `Session not found` 是不可恢复的，重试同一个 id 只会一直 404。
- **以为会话 id 有安全性。** 它就是一个 UUID，泄露即可冒用。
- **多实例不做粘性会话。** 一半请求 404，看起来像「随机失败」。
- **无状态模式里用了有状态工具。** 表现为「计数器永远是 1」「分页永远从头开始」。
- **服务端重启后客户端不重建。** 需要显式检测 404 → 重新 `initialize` → 更新 id。

## 10. 重点总结

- **会话 = 服务端内存里的 `Map<uuid, transport>`**：断 TCP 不影响，进程重启即失效。
- **状态码有语义**：初始化 200 + `Mcp-Session-Id`，通知 202，SSE 走 GET 200，DELETE 200。
- **`connect()` 不校验会话**：带旧 id 也返回成功，第一次请求才 404 `-32001 Session not found`。
- **会话之间完全隔离**，共享状态要自己做。
- **无状态模式没有会话头，也没有状态**：计数器停在 1 就是最直接的证据。
- 上线前要回答三个问题：粘不粘、能不能重建、id 之外还有没有鉴权。

## 11. 参考

- [MCP specification — Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http)
- [MCP specification — Session management](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#session-management)
- [@modelcontextprotocol/sdk (npm)](https://www.npmjs.com/package/@modelcontextprotocol/sdk)
