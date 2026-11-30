# Molis Auth Worker

后端位于 `rust/`，使用 Rust 编译为 WASM，在 Cloudflare Workers 上运行并通过 D1 持久化数据。

- [本地开发与验证](../README.md)
- [后端架构与安全边界](../docs/architecture.md)
- [Cloudflare 环境配置与部署](../docs/cloudflare-deployment.md)

## Billing 内网传输

- 将同一份高熵 32 字节随机值以无填充 base64url 写入两服务各自的私有配置。Auth 使用 `secrets/<env>.properties` 的 `MOLIS_INTERNAL_SECRET`，线上按环境分别配置。Worker 间通过 `X-Molis-Internal-Secret` 传递。
- test/prod 的 Auth 配置生成 `BILLING` Service Binding，指向同环境 Billing Worker 的 `BillingInternal` 命名入口。Billing 反向绑定同环境 Auth Worker 的 `AuthInternal` 入口。线上 Auth 公网入口对 `/internal/v1/*` 返回 `404 NOT_FOUND`。
- 本地 dev 由 Auth 的现有启动器监听 `127.0.0.1:8787`，出站固定为 `127.0.0.1:8788`。test 的本地启动配置保持封闭。缺少线上绑定或共享密钥时，出站返回 `503 BILLING_UNAVAILABLE`。
- 同源 BFF 验证浏览器会话和 CSRF 后，调用 `rust/src/runtime/internal-transport.js` 中的 `upstreamFetch`。必填的 `accessToken` 来自当前服务端网页会话。出站重建 Authorization 和共享密钥头，禁止重定向，账务结果按同源 BFF 合同返回。
### AuthInternal 请求与响应

各路由接受 POST JSON，拒绝未知请求字段。前三个会话相关路由还需携带当前环境的中央 Bearer Token。

| 路由 | 请求 JSON | `data` |
| --- | --- | --- |
| `/internal/v1/sessions/introspect` | `{sessionScope?}` | `{userId,clientId,clientType,applicationId,isConsole}` |
| `/internal/v1/subjects/verify` | `{product:"WORK",owner:{kind,id},sessionScope?,allowDisabledTenant?}`。个人 ID 可省略 | 会话字段加 `{product,owner,role}`。团队主体另含 `tenantStatus` |
| `/internal/v1/platform/audit/authorize` | `{}` | `{userId,permission:"AUDIT_READ"}` |
| `/internal/v1/tenants/members/verify` | `{tenantId,userIds}`。要求 1 到 200 个各不相同的合法 ID，无需 Bearer | `{tenantId,tenantStatus,activeMembers:[{userId,membershipId,role}]}` |

- `sessionScope` 缺省为 `CONSOLE_WEB`，限定配置的 `AUTH_WEB_CLIENT_ID`、WEB 类型和 Auth 控制台 Origin。`ANY` 用于服务间核验，接受当前环境有效的 WEB、MACOS、CLI 会话。两种范围均检查用户、客户端、应用、环境、令牌有效期和会话撤销状态。平台审计固定走 `CONSOLE_WEB`，还需当前 `AUDIT_READ` 权限。
- 主体核验在一次 D1 批量读取中复核凭证、团队状态和成员角色。没有活跃成员身份返回 404。`allowDisabledTenant` 缺省为 false，停用团队返回 403 `TENANT_DISABLED`。Billing 的历史读取传 true，再按当前角色授权。Auth 公共团队详情仍对停用团队返回 403。
- 成员批量核对仅返回所列 ID 中当前 `ACTIVE` 的团队成员和团队状态。团队不存在返回 404，缺失或错误的私有传输密钥也返回 404。Billing 可以据此检查团队 Credit 写入或核对席位身份。
- 私有核验入口不续活。Billing 在用户账务写入及幂等回放前重新验证。验证返回与 Billing D1 提交之间存在跨库时间窗口，后续请求重新读取 Auth 权限。

### 邀请通知

MOCK 环境在邀请事务内写通知记录。LIVE 邮件在邀请提交后尝试发送，幂等回放复用原响应。账号邀请使用接收方最早绑定的已验证邮箱，手机号邀请继续通过控制台待处理列表交付。目的邮箱每小时最多尝试 10 次。投递结果以 `auth.invitation.notify` 记录，不包含收件地址。
