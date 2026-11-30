---
title: MCP 授权实测：从 401 那行 WWW-Authenticate 到拿到 token，SDK 替你做了几步
date: 2026-11-30 10:18:40
description: 用 @modelcontextprotocol/sdk 1.32.2 起一个带 OAuth 2.1 的 MCP server，手工走完 401 挑战、保护资源元数据发现、动态客户端注册、PKCE、换 token、越权调用、刷新、吊销全链路。SDK 的 mcpAuthRouter 只负责把端点铺好，PKCE 校验、401 头组装、scope 判定都在它内部完成，而 provider 侧的 exchangeAuthorizationCode 拿到的 code_verifier 恒为 undefined。
categories:
  - 技术
tags:
  - MCP
  - OAuth
  - 鉴权
cover: /img/2026/11/mcp-auth.jpg
---

> MCP 的鉴权不是在传输层塞个 Bearer token 就完事——规范定义了一整条 401 挑战 → 元数据发现 → 动态注册 → PKCE → 换 token 的链路，而 `@modelcontextprotocol/sdk` 1.32.2 把这条链路铺成了现成端点。这篇用 SDK 起一个最小授权服务器，手工把每一步的原始请求响应抓下来：**PKCE 由 SDK 在 token handler 里本地校验，provider 侧的 `exchangeAuthorizationCode` 根本拿不到 `code_verifier`；`WWW-Authenticate` 头的 `resource_metadata` 参数是客户端发现受保护资源的唯一入口；scope 不足时 403 和 token 无效时 401 是两个完全不同的分支。**

环境：Node.js 24.19.0，`@modelcontextprotocol/sdk@1.32.2` + `express`，服务器跑在 `http://127.0.0.1:3941`，受保护资源是 `/mcp`。所有请求用 `fetch` 手工发出，没有 SDK 客户端参与——目的是看链路上真实流动的字节。

## 1. 结论先行

| 步骤 | 实测结果 |
| --- | --- |
| 不带 token 调 `/mcp` | `401` + `WWW-Authenticate: Bearer error="invalid_token", ..., resource_metadata=".../.well-known/oauth-protected-resource/mcp"` |
| 保护资源元数据 | `GET /.well-known/oauth-protected-resource/mcp` 返回 `resource`、`authorization_servers`、`scopes_supported` |
| 授权服务器元数据 | `GET /.well-known/oauth-authorization-server` 返回 `authorization_endpoint`、`token_endpoint`、`registration_endpoint`、`code_challenge_methods_supported: ["S256"]` |
| 动态注册 | `POST /register` → `201` + `client_id`、`client_id_issued_at`，`token_endpoint_auth_method: "none"` |
| 缺 `code_challenge` 的授权请求 | `302` 回跳带 `error=invalid_request`，**错误详情是 zod 的原始校验输出**（字段名、路径全在 URL 里） |
| 错误 `code_verifier` 换 token | `400 invalid_grant: code_verifier does not match the challenge` |
| 正确 `code_verifier` | `200` + `access_token`、`refresh_token`、`scope` |
| 同一授权码重放 | 仍是 `400 invalid_grant`（因为 verifier 已经对不上已删除的 code） |
| 带 token 调 `tools/call` | `200`，`extra.authInfo` 里有 `token`、`clientId`、`scopes`、`expiresAt` |
| 伪造 token | `401` + `WWW-Authenticate: error="invalid_token"` |
| scope 不足（持 `mcp:write` 调要 `mcp:read` 的端点） | `403` + `WWW-Authenticate: error="insufficient_scope", scope="mcp:read"` |
| `refresh_token` 换新 token | `200`，`scope` 原样带回 |
| `revoke` 后复用 | `401 invalid_token` |

三句话：

1. **`mcpAuthRouter` 铺的是端点，不是逻辑**。`/authorize`、`/token`、`/register`、`/revoke` 和两个 `.well-known` 都由它生成，但 PKCE 校验在 token handler 内部、401/403 的头在 `requireBearerAuth` 内部、元数据路径由 `getOAuthProtectedResourceMetadataUrl` 拼——这三件事的位置必须记住，否则改不动。
2. **provider 侧看不到 `code_verifier`**。`exchangeAuthorizationCode(client, code, verifier, ...)` 的第三个参数默认是 `undefined`，因为 SDK 已经用 `challengeForAuthorizationCode()` 返回值在本地校验过了。
3. **`WWW-Authenticate` 是发现机制的入口**。客户端拿到 401 后从 `resource_metadata` 参数取 URL，再去发现授权服务器——不认这个头就没有后续。

## 2. 实验怎么搭的

三个文件：`server.js`（授权服务器 + MCP 资源服务器）、`flow.mjs`（12 步手工探测）。核心是 SDK 的两个工厂：

```javascript
// 作用：MCP 的授权服务器端点工厂，一次铺出 7 个路由
app.use(mcpAuthRouter({
  provider,                    // 我们实现的 OAuthServerProvider
  issuerUrl: BASE,
  resourceServerUrl: MCP_URL,  // AS 与 RS 分开时必填
  scopesSupported: ["mcp:read", "mcp:write"],
  resourceName: "auth-lab MCP",
}));

// 作用：受保护资源的 Bearer 校验中间件
const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(MCP_URL);
const bearer = requireBearerAuth({ verifier: provider, requiredScopes: ["mcp:read"], resourceMetadataUrl });
```

`provider` 要实现 `OAuthServerProvider` 接口，六个方法：

```typescript
// 作用：provider 接口的全部方法（来自 SDK 的 provider.d.ts）
interface OAuthServerProvider {
  get clientsStore(): OAuthRegisteredClientsStore;
  authorize(client, params: AuthorizationParams, res: Response): Promise<void>;
  challengeForAuthorizationCode(client, authorizationCode): Promise<string>;
  exchangeAuthorizationCode(client, authorizationCode, codeVerifier?, redirectUri?, resource?): Promise<OAuthTokens>;
  exchangeRefreshToken(client, refreshToken, scopes?, resource?): Promise<OAuthTokens>;
  verifyAccessToken(token): Promise<AuthInfo>;
  revokeToken?(client, request): Promise<void>;
}
```

`clientsStore` 只需要 `getClient` 和可选的 `registerClient`——后者就是动态注册的落库点，`client_id` 由 SDK 生成。

## 3. 第一道门：401 和它头上的资源指针

任何请求不带 `Authorization` 打 `/mcp`：

```text
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer error="invalid_token", error_description="Missing Authorization header",
                  scope="mcp:read", resource_metadata="http://127.0.0.1:3941/.well-known/oauth-protected-resource/mcp"
Content-Type: application/json; charset=utf-8

{"error":"invalid_token","error_description":"Missing Authorization header"}
```

四个参数各有用途：`error="invalid_token"` 是 RFC 6750 的标准错误码；`error_description` 给人看；`scope` 声明**这个资源要求什么**；`resource_metadata` 是关键——客户端从这里知道去哪找元数据。

注意 `resource_metadata` 的路径是 `/.well-known/oauth-protected-resource/mcp`，不是裸的 `/mcp`。这个 URL 由 `getOAuthProtectedResourceMetadataUrl(new URL('http://127.0.0.1:3941/mcp'))` 拼出来，实测输出：

```text
http://127.0.0.1:3941/.well-known/oauth-protected-resource/mcp
```

## 4. 发现：两份元数据，职责不同

### 4.1. 保护资源元数据（RS 的）

```text
GET /.well-known/oauth-protected-resource/mcp
{
    "resource": "http://127.0.0.1:3941/mcp",
    "authorization_servers": ["http://127.0.0.1:3941/"],
    "scopes_supported": ["mcp:read", "mcp:write"],
    "resource_name": "auth-lab MCP"
}
```

`resource` 字段必须是 MCP 服务器的规范 URL，`authorization_servers` 是**数组**——一个受保护资源可以由多个授权服务器发 token。

### 4.2. 授权服务器元数据（AS 的）

```text
GET /.well-known/oauth-authorization-server
{
    "issuer": "http://127.0.0.1:3941/",
    "authorization_endpoint": "http://127.0.0.1:3941/authorize",
    "response_types_supported": ["code"],
    "code_challenge_methods_supported": ["S256"],
    "token_endpoint": "http://127.0.0.1:3941/token",
    "token_endpoint_auth_methods_supported": ["client_secret_post", "none"],
    "grant_types_supported": ["authorization_code", "refresh_token"],
    "scopes_supported": ["mcp:read", "mcp:write"],
    "revocation_endpoint": "http://127.0.0.1:3941/revoke",
    "registration_endpoint": "http://127.0.0.1:3941/register"
}
```

两个值得注意的字段：

- `code_challenge_methods_supported` 只有 `S256`，没有 `plain`——OAuth 2.1 移除了 `plain`，SDK 的 `authorize` 处理器把 `code_challenge_method` 写成 `z.literal('S256')`，传别的值直接校验失败。
- `token_endpoint_auth_methods_supported` 含 `none`，这是公共客户端（CLI、桌面应用）的用法——没有 client secret，安全性全靠 PKCE。

## 5. 动态注册：不预登记也能跑

```text
POST /register
{"client_name":"auth-lab-probe","redirect_uris":["http://127.0.0.1:3942/callback"],
 "token_endpoint_auth_method":"none", ...}

201 Created
cache-control: no-store
{"redirect_uris":["http://127.0.0.1:3942/callback"],"token_endpoint_auth_method":"none",
 "grant_types":["authorization_code","refresh_token"],"response_types":["code"],
 "client_name":"auth-lab-probe","scope":"mcp:read mcp:write",
 "client_id":"1d3389e7-51e7-43af-b4aa-6c248fae72e8","client_id_issued_at":1796010385}
```

`client_id` 由 SDK 生成，`client_id_issued_at` 是 Unix 秒。`scope` 字段是**注册时申请的**，与后面授权时请求的 scope 是两回事。SDK 的 `registerClient` 默认还会签发 `client_secret`（30 天过期），`token_endpoint_auth_method: "none"` 时不发。

## 6. 授权端点：PKCE 是强制项

带上 `code_challenge` 与 `code_challenge_method=S256`：

```text
GET /authorize?response_type=code&client_id=...&redirect_uri=http://127.0.0.1:3942/callback
    &code_challenge=<base64url(sha256(verifier))>&code_challenge_method=S256
    &state=xyz-123&scope=mcp:read&resource=http://127.0.0.1:3941/mcp

302 Found
location: http://127.0.0.1:3942/callback?code=caeab27e-430b-40a0-b31c-e6eb59b0274b&state=xyz-123
```

省掉 `code_challenge` 再打一次，回跳里带的是错误：

```text
302 Found
location: http://127.0.0.1:3942/callback?error=invalid_request&error_description=%5B%0A++%7B%0A++++%20%20%22expected%22%3A+%22string%22%2C%2B...%22path%22%3A+%5B%0A++++++%20%20%20%20%22code_challenge%22%0A++++%5D%2C...
```

URL 解码后是一段 **zod 的原始校验输出**：

```json
[
  { "expected": "string", "code": "invalid_type", "path": ["code_challenge"],
    "message": "Invalid input: expected string, received undefined" },
  { "code": "invalid_value", "values": ["S256"], "path": ["code_challenge_method"],
    "message": "Invalid input: expected \"S256\"" }
]
```

这是个**实现细节泄露**：`authorizationHandler` 把 `zod` 的 `parseResult.error.message` 直接塞进了 `error_description`。生产上应该自己包一层，否则客户端能看到你的 schema 字段名。另外注意：**授权失败也走 302 回跳**，不是 4xx——OAuth 的错误是返回给 redirect_uri 的，这是规范行为。

## 7. 换 token：SDK 在本地校验 PKCE

这一步有个容易踩空的设计。用**错误**的 `code_verifier`：

```text
POST /token
grant_type=authorization_code&code=...&client_id=...&redirect_uri=...&code_verifier=wrong-verifier

400 Bad Request
{"error":"invalid_grant","error_description":"code_verifier does not match the challenge"}
```

换成正确的：

```text
200 OK
{"access_token":"<uuid>","token_type":"Bearer","expires_in":3600,
 "refresh_token":"<uuid>","scope":"mcp:read"}
```

关键在于**这两次请求服务端日志的差别**。正确那次，provider 的 `exchangeAuthorizationCode` 被调用时：

```text
[srv] exchangeAuthorizationCode {
  client_id: '9d9d553d-4312-4e5b-ac18-b85be99d451b',
  verifier_received: 'undefined'
}
```

`verifier` 是 `undefined`。翻 SDK 的 `token.js:63-73` 就明白了：

```javascript
const skipLocalPkceValidation = provider.skipLocalPkceValidation;
// Perform local PKCE validation unless explicitly skipped
if (!skipLocalPkceValidation) {
  const codeChallenge = await provider.challengeForAuthorizationCode(client, code);
  if (!(await verifyChallenge(code_verifier, codeChallenge))) {
    throw new InvalidGrantError('code_verifier does not match the challenge');
  }
}
// Passes the code_verifier to the provider if PKCE validation didn't occur locally
const tokens = await provider.exchangeAuthorizationCode(client, code,
    skipLocalPkceValidation ? code_verifier : undefined, redirectUri, ...);
```

也就是说：**默认路径下 PKCE 由 SDK 校验，provider 拿不到明文 verifier**；只有 provider 显式声明 `skipLocalPkceValidation: true`（例如上游已有授权服务器、verifier 要转给它）时，`exchangeAuthorizationCode` 才会收到 `code_verifier`。

这个坑我实际踩了：第一版 provider 里自己又算了一遍 `sha256(code_verifier)` 跟 `challenge` 比对，结果永远是 `undefined` 算出来的哈希，token 端点直接 500。日志里表现为：

```text
[srv] token reject: PKCE mismatch { got: 'dCEA..., want: 'ReGip2gso2No...' }
```

### 7.1. 授权码是一次性的

用同一个 code 再换一次：

```text
400 Bad Request
{"error":"invalid_grant","error_description":"code_verifier does not match the challenge"}
```

报错信息有点误导——真正原因是 code 已被删除（`challengeForAuthorizationCode` 返回空串，所以 `verifyChallenge` 对不上）。服务端日志两次都打了 `challengeForAuthorizationCode`，第一次成功、第二次仍然「找到」是因为我的 provider 没在 `challengeForAuthorizationCode` 里删 code（这是对的，删了就没法校验了），但 `exchangeAuthorizationCode` 里 `codes.delete(code)` 已经把它消费掉。**结论：授权码一次性，重放必失败，但错误码不直说。**

## 8. 调 MCP：authInfo 里到底有什么

三步握手：`initialize` → `notifications/initialized` → `tools/call`。前两步都要带 `Authorization: Bearer <token>`。

```text
POST /mcp  (initialize)
200 OK  content-type: text/event-stream
mcp-session-id: 2a9a8706-5f45-4ab5-8280-7bf102b3a98f

event: message
data: {"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},
      "serverInfo":{"name":"auth-lab","version":"1.0.0"}},"jsonrpc":"2.0","id":1}
```

```text
POST /mcp  (notifications/initialized)
202 Accepted
```

```text
POST /mcp  (tools/call whoami)
200 OK  content-type: text/event-stream
data: {"result":{"content":[{"type":"text","text":
  "{\"authInfo\":{\"token\":\"<uuid>\",\"clientId\":\"1d3389e7-...\",
    \"scopes\":[\"mcp:read\"],\"expiresAt\":1796013985}}"}]},"jsonrpc":"2.0","id":2}
```

工具层拿到的 `extra.authInfo` 就是 `verifyAccessToken()` 的返回值，字段固定：`token`、`clientId`、`scopes`、`expiresAt`。**它拿不到原始请求头**——Bearer token 的解析发生在中间件里，透传到工具层的只有这个对象。这一条和 mcp-server 那篇的结论一致：鉴权边界在传输层，工具层只看到已认证的结论。

### 8.1. 服务端路由的一个真 bug

多会话场景下，第二个请求（带 `mcp-session-id`）报 `400 Bad Request: Server not initialized`。原因是我的路由在每个无 sid 的 POST 上都 new 一个 transport，而 `t.sessionId` 在首个 `handleRequest` 完成前是 `undefined`，`transports.set(undefined, t)` 存了个废键。

修法是挂到 SDK 的 `onsessioninitialized` 钩子上。**但 Node 版 `StreamableHTTPServerTransport` 不转发这个属性**——赋值 `t.onsessioninitialized = fn` 完全不生效（它内部是 `WebStandardStreamableHTTPServerTransport`，钩子只能从构造函数 options 传入，见 `webStandardStreamableHttp.js:76` 的 `this._onsessioninitialized = options.onsessioninitialized`）。要穿透包装：

```javascript
// 作用：Node 包装层不转发 onsessioninitialized，必须设到内部 web transport 上
t._webStandardTransport._onsessioninitialized = (sessionId) => {
  transports.set(sessionId, t);
};
```

这是私有字段，属于对 SDK 1.32.2 的实现依赖，升级要复查。

## 9. 三个失败分支：401、403、500 的区别

### 9.1. 伪造 token → 401

```text
POST /mcp  (Authorization: Bearer forged-token)
401 Unauthorized
WWW-Authenticate: Bearer error="invalid_token", error_description="Unknown access token",
                  scope="mcp:read", resource_metadata=".../.well-known/oauth-protected-resource/mcp"
```

### 9.2. scope 不足 → 403

申请一个只有 `mcp:write` 的 token，再打要求 `mcp:read` 的 `/mcp`：

```text
403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", error_description="Insufficient scope",
                  scope="mcp:read", resource_metadata=".../.well-known/oauth-protected-resource/mcp"
{"error":"insufficient_scope","error_description":"Insufficient scope"}
```

**401 是「你是谁」，403 是「你能干什么」**。`requiredScopes: ["mcp:read"]` 是 `requireBearerAuth` 的参数，不是 MCP 协议的字段。

### 9.3. 抛普通 Error 会变 500

第一版 `verifyAccessToken` 里我 `throw new Error("invalid_token")`，结果：

```text
500 Internal Server Error
{"error":"server_error","error_description":"Internal Server Error"}
```

`bearerAuth` 中间件只认 `InvalidTokenError` / `InsufficientScopeError` 这两个 SDK 异常类（`bearerAuth.js:67`），其他一律当服务端错误。正确写法：

```javascript
// 作用：token 无效必须抛 SDK 的 InvalidTokenError，否则中间件按 500 处理
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

if (!rec) throw new InvalidTokenError("Unknown access token");
if (Date.now() > rec.expiresAt) throw new InvalidTokenError("Access token expired");
```

## 10. 刷新与吊销

刷新：`grant_type=refresh_token` 返回新的 `access_token`，`refresh_token` 原样带回（轮转由 provider 决定，我的实现不轮转）：

```text
200 OK
{"access_token":"<new>","token_type":"Bearer","expires_in":3600,
 "refresh_token":"<same as before>","scope":"mcp:read"}
```

吊销后复用同一个 access token：

```text
POST /revoke  token=<access_token>&client_id=...
200 OK  {}

POST /mcp  (Bearer <revoked token>)
401 Unauthorized
WWW-Authenticate: Bearer error="invalid_token", error_description="Unknown access token", ...
```

吊销立刻生效——因为 `verifyAccessToken` 是每次请求都查表的，没有本地缓存。

## 11. 常见坑

1. **`resource_metadata` 的 URL 是拼出来的**，用 `getOAuthProtectedResourceMetadataUrl(mcpUrl)` 生成，别手写 `/​.well-known/oauth-protected-resource`。
2. **provider 的 `exchangeAuthorizationCode` 拿不到 `code_verifier`**。默认 SDK 本地校验 PKCE；要自己校验（转发上游）才设 `skipLocalPkceValidation: true`。
3. **授权失败也走 302 回跳**，错误在 `redirect_uri` 的 query 里，不是 4xx 状态码。
4. **zod 校验错误会原样泄露到 `error_description`**，字段名和路径全在 URL 里，生产上要包一层。
5. **`verifyAccessToken` 必须抛 `InvalidTokenError`**，抛普通 `Error` 会被中间件当 500。
6. **AS 与 RS 分离时要传 `resourceServerUrl`**，否则元数据里的 `resource` 会指向授权服务器自己。
7. **Node 版 transport 的 `onsessioninitialized` 不能直接赋值**，要设到 `t._webStandardTransport._onsessioninitialized`，否则多会话全挂。
8. **`requiredScopes` 是 `requireBearerAuth` 的参数**，scope 不足返回 403 而不是 401。
9. **`extra.authInfo` 里没有原始请求头**，工具层要用户身份就在 provider 的 `verifyAccessToken` 里查全塞进去。

## 12. 重点总结

MCP 的鉴权是一条完整 OAuth 2.1 链路，SDK 1.32.2 用两个工厂铺好了全部端点，但有三处行为藏在源码里：

- **PKCE 在 token handler 本地校验**，`exchangeAuthorizationCode` 的 `verifier` 参数默认 `undefined`；只有 `skipLocalPkceValidation: true` 才拿到明文。
- **401/403 的分叉在 `requireBearerAuth`**，取决于 provider 抛的是 `InvalidTokenError` 还是 scope 不够；抛错类型不对会变 500。
- **多会话的会话登记要走 `_webStandardTransport._onsessioninitialized`**，Node 包装层不转发公开属性。

`WWW-Authenticate` 的 `resource_metadata` 参数是整条链的入口：客户端从这里发现受保护资源 → 授权服务器 → 动态注册 → PKCE → token。漏掉这一行头，或者把它写死成错误路径，客户端就停在 401 上。

工程上的最小可用集：`mcpAuthRouter({provider, issuerUrl, resourceServerUrl, scopesSupported})` + `requireBearerAuth({verifier: provider, requiredScopes, resourceMetadataUrl})` + 一个实现六个方法的 provider。生产上还要补三件 SDK 不给的事：授权码与 token 的持久化（内存 `Map` 重启即失效）、登录页（`authorize` 里直接 res.redirect 等于免鉴权）、以及 scope 到业务的映射。

## 13. 参考

- [MCP Specification — Authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [RFC 9728: OAuth 2.0 Protected Resource Metadata](https://datatracker.ietf.org/doc/html/rfc9728)
- [RFC 7636: Proof Key for Code Exchange (PKCE)](https://datatracker.ietf.org/doc/html/rfc7636)
- [@modelcontextprotocol/sdk — server/auth 源码](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/src/server/auth)
- 本机原始输出：`D:\dev-environment\odd-jobs\exp-2026-11-30\oauth\flow-final.txt`（12 步请求/响应）、`server-final.txt`（服务端日志）
