---
title: MCP 服务端主动说话：订阅、日志、进度、elicitation 四件套实测
date: 2026-12-01 09:58:24
description: 用 @modelcontextprotocol/sdk 1.32.2 的 in-memory 双端把四种「服务端主动」能力逐一跑通并抓原始 JSON-RPC 帧：McpServer 根本不注册 resources/subscribe（客户端得到 -32601）、subscription 只是客户端行为服务端照发不误、logging 不声明能力时 sendLoggingMessage 静默丢弃、setLevel 只影响服务端过滤而不影响传输、elicitation 缺能力时服务端拿到 "Client does not support form elicitation"、注册了 progress 的通知 handler 会把 onprogress 饿死。
categories:
  - 技术
tags:
  - MCP
  - 通知
  - 协议实测
cover: /img/2026/12/mcp-push-notifications.jpg
---

> MCP 的前面几篇都在讲「客户端问、服务端答」。规范里还有另一半：**服务端主动推**。这篇用 SDK 的 in-memory 传输把四种能力各跑了一遍，每一帧 JSON-RPC 都原样抓下来。结论有四个意外：`McpServer` 压根没注册 `resources/subscribe`（客户端调用直接 `-32601 Method not found`）；订阅是纯客户端礼貌，服务端不查订阅者也照样推送；`sendLoggingMessage` 在没有声明 `logging` 能力时**静默丢弃**，不报错；注册了 `notifications/progress` 的 handler 之后，`callTool` 的 `onprogress` 回调会一条都收不到。

环境：Node.js 24.19.0，`@modelcontextprotocol/sdk@1.32.2`，`InMemoryTransport.createLinkedPair()` 双端直连，协议版本 `2025-11-25`。所有时间戳与帧都是原始输出，逐字贴在正文里。

## 1. 结论先行

| 能力 | 实测结果 |
| --- | --- |
| `resources/subscribe` | `McpServer` **不注册**这个 handler，客户端调用得到 `-32601 Method not found`；要自己 `server.server.setRequestHandler(SubscribeRequestSchema, …)` |
| 订阅过滤 | SDK **不按订阅者过滤**：客户端从没 subscribe，服务端 `sendResourceUpdated()` 照样推给它 |
| `sendLoggingMessage` | 没声明 `capabilities.logging` 时**静默返回**（不抛错）；声明后正常推送 |
| `logging/setLevel` | 服务端按级别过滤：`setLevel("warning")` 后 5 条变 2 条（`warning` + `error`） |
| `elicitation/create` | 客户端缺 `elicitation` 能力时，服务端拿到 `Error: Client does not support form elicitation.` |
| 用户拒绝 | `action: "decline"` 时 `content` 是 `undefined`，不是空对象 |
| `notifications/progress` | 注册了同名通知 handler 后，`onprogress` 收到 **0** 条；不注册则收到 **1** 条（只有自己 token 那条） |
| `tools/list_changed` | 连接后再 `registerTool` **自动广播**一次；再显式 `sendToolListChanged()` 就是第二次（重复） |

三句话：

1. **`McpServer` 是薄壳**。它替你注册了 `resources/list`、`resources/read`、`tools/*`、`prompts/*`，但 `resources/subscribe`、`resources/unsubscribe`、`logging/setLevel`（未声明能力时）全都没有，得手动挂。
2. **能力声明决定推送是否发生**，而且失败方式不一致：logging 是静默丢弃，elicitation 是抛异常，subscribe 是 `-32601`。
3. **通知 handler 会抢走回调**。`setNotificationHandler(ProgressNotificationSchema, …)` 一注册，`callTool(..., { onprogress })` 就废了——两者不是叠加，是互斥。

## 2. 实验怎么搭的

一对内存传输，在 `send()` 上套一层打印，不解析、不美化：

```javascript
// 作用：把每一帧 JSON-RPC 原样打印（含方向和时间偏移）
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

export function sniffedPair(label = "") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const t0 = Date.now();
  const tap = (name, transport) => {
    const send = transport.send.bind(transport);
    transport.send = async (msg, opts) => {
      const ms = String(Date.now() - t0).padStart(5);
      console.log(`[${ms}ms] ${label}${name} >> ${JSON.stringify(msg)}`);
      return send(msg, opts);
    };
    return transport;
  };
  return [tap("cli", clientSide), tap("srv", serverSide)];
}
```

服务端用高层 `McpServer`（就是平时写 MCP server 用的那个），客户端用 `Client`。两边都用 `connect()` 挂到配对的传输上。

## 3. 资源订阅：SDK 不给你注册，也不按订阅过滤

### 3.1. 第一道坎：`resources/subscribe` 是 `-32601`

一个只 `registerResource` 的 server，客户端调 `subscribeResource`：

```text
subscribeResource 失败: code=-32601 message=MCP error -32601: Method not found
```

原因是 `McpServer.setResourceRequestHandlers()` 只注册了三个 handler：

```javascript
// 作用：SDK 实际注册的 resources 相关 handler（server/mcp.js:386）
this.server.setRequestHandler(ListResourcesRequestSchema, ...);
this.server.setRequestHandler(ListResourceTemplatesRequestSchema, ...);
this.server.setRequestHandler(ReadResourceRequestSchema, ...);
```

`subscribe` / `unsubscribe` 不在其中。而 `initialize` 时服务端声明的能力只有：

```json
{"resources":{"listChanged":true},"tools":{"listChanged":true}}
```

规范里 `resources.subscribe` 应该是一个布尔能力位，SDK 这里没给。所以要么自己注册 handler，要么别用订阅。

### 3.2. 手动注册后才通

```javascript
// 作用：订阅是服务端自己的责任，SDK 不记录订阅者
const subscribers = new Set();

server.server.setRequestHandler(SubscribeRequestSchema, async (req) => {
  subscribers.add(req.params.uri);
  return {};
});
server.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
  subscribers.delete(req.params.uri);
  return {};
});
```

原始帧：

```text
[   16ms] cli >> {"method":"resources/subscribe","params":{"uri":"lab://counter"},"jsonrpc":"2.0","id":2}
[srv] subscribe lab://counter（订阅者数 1）
[   17ms] srv >> {"result":{},"jsonrpc":"2.0","id":2}
```

推送端的帧：

```text
[   17ms] srv >> {"method":"notifications/resources/updated","params":{"uri":"lab://counter"},"jsonrpc":"2.0"}
[   18ms] cli >> {"method":"resources/read","params":{"uri":"lab://counter"},"jsonrpc":"2.0","id":4}
[   18ms] srv >> {"result":{"contents":[{"uri":"lab://counter","text":"2"}]},"jsonrpc":"2.0","id":4}
```

注意时序：`notifications/resources/updated` 里**只有 uri，没有新值**。客户端必须再发一次 `resources/read` 才拿到内容——这是规范的有意设计（通知只说「变了」，不保证内容大小）。

### 3.3. 关键：不订阅也会收到

把 subscribe handler 去掉，客户端从不订阅，服务端直接 `sendResourceUpdated()`：

```text
客户端从未调用 resources/subscribe，直接让服务端推送：
  收到 updated 通知 1 条（0 = SDK 真的按订阅过滤；1 = 广播给所有连接）
```

结论：**`sendResourceUpdated` 是广播**。SDK 不看谁订阅了，`options` 里也没有目标过滤。想只推给订阅者，必须像上面那样自己维护 `Set` 并在发送前判断——我第一版就是这么写的，日志里能看到：

```text
[srv] 无订阅者，不发通知 counter=1
[srv] subscribe lab://counter（订阅者数 1）
[srv] sent resources/updated counter=2
[srv] sent resources/updated counter=3
[srv] unsubscribe lab://counter（订阅者数 0）
[srv] 无订阅者，不发通知 counter=4
```

总计收到 `updated` 通知：**2 条**（订阅期间的两次 bump）。

## 4. 日志：不声明能力就是静默丢弃

### 4.1. 第一个陷阱：能力没声明，消息蒸发

先按普通方式建 server（不传 `capabilities`），工具里循环发五个级别：

```text
--- 1. 不设 setLevel 直接 emit
[srv] sent level=debug
[srv] sent level=info
[srv] sent level=notice
[srv] sent level=warning
[srv] sent level=error
   收到 0 条
```

服务端没报任何错，客户端一条没收到。翻源码：

```javascript
// 作用：没有 logging 能力时直接 return，连异常都不抛（server/index.js:404）
async sendLoggingMessage(params, sessionId) {
  if (this._capabilities.logging) {
    if (!this.isMessageIgnored(params.level, sessionId)) {
      return this.notification({ method: 'notifications/message', params });
    }
  }
}
```

`if` 不成立就返回 `undefined`。`await` 也不报错。**这是最容易白查半小时的一类问题。**

### 4.2. 声明能力后正常

```javascript
// 作用：logging 能力必须在构造时声明
const server = new McpServer(
  { name: "log-lab", version: "1.0.0" },
  { capabilities: { logging: {} } }
);
```

```text
[   16ms] srv >> {"method":"notifications/message","params":{"level":"debug","data":"this is debug","logger":"lab"},"jsonrpc":"2.0"}
[   21ms] srv >> {"method":"notifications/message","params":{"level":"info","data":"this is info","logger":"lab"},"jsonrpc":"2.0"}
[   21ms] srv >> {"method":"notifications/message","params":{"level":"notice","data":"this is notice","logger":"lab"},"jsonrpc":"2.0"}
[   21ms] srv >> {"method":"notifications/message","params":{"level":"warning","data":"this is warning","logger":"lab"},"jsonrpc":"2.0"}
[   21ms] srv >> {"method":"notifications/message","params":{"level":"error","data":"this is error","logger":"lab"},"jsonrpc":"2.0"}
```

### 4.3. `setLevel` 是服务端过滤，不是传输过滤

客户端调 `setLoggingLevel("warning")` 之后，同样的 5 条只到达 2 条：

```text
--- 2. setLevel('warning') 后 emit
[srv] sent level=debug
[srv] sent level=info
[srv] sent level=notice
[cli] got level=warning data="this is warning"
[srv] sent level=warning
[cli] got level=error data="this is error"
[srv] sent level=error
   收到 2 条: ["warning","error"]
```

注意 `[srv] sent level=debug` 仍然打印了——服务端确实调了 `sendLoggingMessage`，但 SDK 内部的 `isMessageIgnored()` 把低于阈值的丢掉了：

```javascript
// 作用：按 severity 序号比较，低于当前会话阈值的丢弃
this.LOG_LEVEL_SEVERITY = new Map(LoggingLevelSchema.options.map((level, index) => [level, index]));
this.isMessageIgnored = (level, sessionId) => {
  const currentLevel = this._loggingLevels.get(sessionId);
  return currentLevel ? this.LOG_LEVEL_SEVERITY.get(level) < this.LOG_LEVEL_SEVERITY.get(currentLevel) : false;
};
```

三个细节：

- **阈值是 per-session 的**（`Map<sessionId, level>`）。stdio 只有一个会话，看起来像全局；HTTP 多会话时每个会话各自独立。
- **不调 `setLevel` 时阈值为空，什么都不过滤**（第一组 5 条全到）。
- `notice` 这个级别夹在 `info` 与 `warning` 之间——规范里七个级别是 `debug/info/notice/warning/error/critical/alert/emergency`，SDK 按数组下标排序。

### 4.4. 能力门禁的三种失败方式

同一段代码，只改 `capabilities`：

```text
无 logging 能力: {"log":"ok","res":"ok"} | 实际收到 log=0 res=1
有 logging 能力: {"log":"ok","res":"ok"} | 实际收到 log=1 res=1
```

两边 `sendLoggingMessage()` 都「成功」（没有抛错），但无能力时消息蒸发。`sendResourceUpdated()` 相反：**不需要任何能力位**，永远发得出去（因为 `McpServer.registerResource` 已经声明了 `resources` 能力）。

## 5. elicitation：唯一会抛错的一个

### 5.1. 正常流程

服务端在工具里向客户端要输入：

```javascript
// 作用：服务端发请求给客户端，等用户填表
const res = await server.server.elicitInput({
  message: "部署到哪个环境？",
  requestedSchema: {
    type: "object",
    properties: {
      env: { type: "string", title: "环境", enum: ["staging", "prod"] },
      confirm: { type: "boolean", title: "确认", default: false },
    },
    required: ["env"],
  },
});
```

原始帧（注意它是服务端发出的**请求**，带 `id`）：

```text
[   15ms] srv >> {"method":"elicitation/create","params":{"message":"部署到哪个环境？","requestedSchema":{"type":"object","properties":{"env":{"type":"string","title":"环境","enum":["staging","prod"]},"confirm":{"type":"boolean","title":"确认","default":false}},"required":["env"]},"mode":"form"},"jsonrpc":"2.0","id":0}
```

客户端应答：

```text
[   20ms] cli >> {"result":{"action":"accept","content":{"env":"staging","confirm":true}},"jsonrpc":"2.0","id":0}
[srv] elicit result action=accept content={"env":"staging","confirm":true}
```

`mode: "form"` 是 SDK 补的默认值（不传也会加上）。结果是 `{ action, content }`，`action` 三态：`accept` / `decline` / `cancel`。

### 5.2. 缺能力：服务端拿到一句英文错误

客户端不声明 `elicitation`：

```text
[srv] elicitInput 抛错: Error: Client does not support form elicitation.
[cli] isError=true [{"type":"text","text":"threw Client does not support form elicitation."}]
```

**服务端侧抛异常，客户端侧看到的是 `isError: true` 的工具结果**——这是四件套里唯一会炸的一个。而且这句英文是 SDK 硬编码的，没有错误码、没有 JSON-RPC error，只能靠 `catch` 里匹配字符串（或者干脆别用，先检查能力）。

### 5.3. 用户拒绝：`content` 是 `undefined`

```text
[srv] action=decline content=undefined
[cli] [{"type":"text","text":"action=decline"}]
```

不是 `{}`，是 `undefined`。所以 `if (res.action !== "accept") return …` 是必须的，直接读 `res.content.env` 会 `TypeError`。

## 6. 进度：注册了通知 handler，`onprogress` 就死了

这一条是我在做别的实验时撞上的，顺手验证了两遍。

同一个 server，两个客户端，唯一差别是「有没有注册 `notifications/progress` 的 handler」：

```text
未注册 handler：onprogress 收到 1 条
注册了 handler：handler 收到 2 条，onprogress 收到 0 条
```

服务端做了什么：发两条进度，一条用调用方的 token，一条用伪造的 `someone-else`。

```javascript
// 作用：服务端发两条进度，第二条的 token 与调用无关
await server.server.notification({
  method: "notifications/progress",
  params: { progressToken: mine ?? "none", progress: 1, total: 2, message: "属于本次调用" },
});
await server.server.notification({
  method: "notifications/progress",
  params: { progressToken: "someone-else", progress: 2, total: 2, message: "不属于本次调用" },
});
```

三种客户端形态的结果：

| 客户端注册了什么 | `onprogress` 收到 | 通知 handler 收到 |
| --- | --- | --- |
| 都没注册 | 1 条（只有自己 token 那条） | — |
| 只给 `callTool(..., { onprogress })` | 1 条 | — |
| 既注册 handler 又给 `onprogress` | **0 条** | 2 条（包括伪造 token） |

两个结论：

1. **`onprogress` 按 token 过滤**，只交给自己这次调用的；通知 handler 收全部，连伪造 token 的也收。
2. **两者互斥**。`setNotificationHandler` 覆盖了 SDK 内部的进度分发入口，`onprogress` 从此再也收不到。要回调就别注册 handler，要全量就别用回调。

### 6.1. 不传 token 时，SDK 会自己造一个

```text
--- 2. 不传 progressToken，只给 onprogress（SDK 是否自造 token）
[srv] 调用方 token=2
```

调用方没传，服务端看到的 `progressToken` 是 `2`——SDK 自动生成的自增数字。这条和 mcp-client 那篇的结论一致，只是这次看到了 token 的来源：客户端 SDK 在 `callTool` 里补的。

### 6.2. 服务端也可以不管 token

`server.server.notification()` 是裸接口，`progressToken: "someone-else"` 照发不误，SDK 不校验归属。规范上应该只发调用方给的那个 token，但**没有任何机制强制**——客户端如果用通知 handler 收，就会收到别人的进度。

## 7. 列表变更：`registerTool` 会自动广播一次

连接之后再注册工具：

```javascript
// 作用：只注册，不显式发通知
server.registerTool("dynamic", { … }, async () => {
  server.registerTool("auto-added", { description: "后加", inputSchema: {} }, async () => ({ … }));
  return { content: [{ type: "text", text: "added" }] };
});
```

```text
[   12ms] srv >> {"method":"notifications/tools/list_changed","jsonrpc":"2.0"}
不显式 sendToolListChanged：收到 1 条 list_changed
```

**`registerTool` 自己发了一条。** 所以照文档写成 `registerTool(...); await sendToolListChanged();` 会变成两条：

```text
[cli] tools/list_changed -> 现在有 2 个工具: dynamic,added-259
[cli] tools/list_changed -> 现在有 2 个工具: dynamic,added-259
```

客户端会**连续重新拉两次列表**。`resources` / `prompts` 同理（`registerResource` / `registerPrompt` 在连接后都会自动发）。

## 8. 四种能力的对照表

| | 能力位 | 缺能力时 | 是否自动注册 handler | 客户端侧失败形态 |
| --- | --- | --- | --- | --- |
| `resources/subscribe` | 规范要求 `resources.subscribe` | `-32601 Method not found` | ✗ 需手动 | 调用抛 `McpError` |
| `resources/updated` | `resources` | 不适用（永远能发） | ✓ | 静默（无订阅者也收到） |
| `notifications/message` | `logging` | **静默丢弃** | ✓（声明能力时） | 什么也收不到 |
| `elicitation/create` | 客户端 `elicitation` | 服务端抛 `Error` | ✓ | 工具结果 `isError: true` |
| `notifications/progress` | 无 | — | ✓ | 与 `onprogress` 互斥 |

## 9. 常见坑

1. **`resources/subscribe` 要手动注册**。`McpServer` 只给 list/read，`subscribe`/`unsubscribe` 都得 `server.server.setRequestHandler(...)`。
2. **订阅不会自动过滤**。`sendResourceUpdated()` 广播给所有连接，服务端得自己维护 `Set<uri>`。
3. **`logging` 能力不声明 = 消息蒸发**，不报错。构造 `McpServer` 时要传 `{ capabilities: { logging: {} } }`。
4. **`setLevel` 是 per-session 的**。HTTP 多会话场景下，A 客户端设成 `error` 不影响 B。
5. **`elicitation` 缺能力时服务端抛英文 `Error`**，没有错误码；客户端只看到 `isError` 工具结果。
6. **`decline` 时 `content` 是 `undefined`**，不是空对象，读属性会 `TypeError`。
7. **注册 `notifications/progress` 的 handler 会让 `onprogress` 彻底失效**，两者只能选一个。
8. **`registerTool` / `registerResource` / `registerPrompt` 在连接后自动发 list_changed**，再显式发一次就是重复，客户端会多拉一轮列表。
9. **`notifications/resources/updated` 只带 uri**。客户端必须自己再 `resources/read`，服务端不要指望通知里带新值。

## 10. 重点总结

MCP 的「服务端主动」这半边，SDK 的实现比「客户端问、服务端答」那半边松得多：

- **订阅是协议里的，过滤不是**：`sendResourceUpdated` 广播，`resources/subscribe` 连 handler 都要自己写。
- **日志是能力门禁的**：`sendLoggingMessage` 无能力时静默返回，是最难排查的一种失败。
- **elicitation 是唯一抛异常的**：服务端 `Error: Client does not support form elicitation.`，客户端只看到 `isError`。
- **进度有两条通道且互斥**：`onprogress` 按 token 过滤、handler 收全量，注册 handler 会饿死 `onprogress`。
- **列表变更是自动的**：`register*` 自己就发，别重复发。

落地建议：写 MCP server 时，先决定「服务端要不要主动说话」。要的话，构造时一次把 `capabilities` 声明齐（`logging`、`resources`），订阅自己实现并在发送前过滤，进度只在客户端明确用 `onprogress` 时发**且不要注册 progress 的 handler**。

## 11. 参考

- [MCP Specification — Server Features](https://modelcontextprotocol.io/specification/2025-06-18/server/resources)
- [MCP Specification — Logging](https://modelcontextprotocol.io/specification/2025-06-18/server/utilities/logging)
- [MCP Specification — Elicitation](https://modelcontextprotocol.io/specification/2025-06-18/client/elicitation)
- [MCP Specification — Progress](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/progress)
- 本机原始输出：`D:\dev-environment\odd-jobs\exp-2026-12-01\`（`s1-subscribe.log` ~ `s9-nosub.mjs`）
