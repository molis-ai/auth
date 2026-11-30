# Auth 订阅与账单的同源转发

账号中心调用 `/api/account/billing/*`。Auth 校验 HttpOnly Cookie 会话及写请求 CSRF，将路径挂载到 Billing 的 `/api/v1/*`，转发原方法、查询串、JSON 和可选的 `Idempotency-Key`。出站请求只携带服务端会话凭据、共享密钥及固定的协议头。账务的路由、字段、业务校验、角色限制与错误码以 [Billing v1 接口合同](https://github.com/molis-ai/molis-billing/blob/main/docs/billing-v1-contract.md) 为准。

Auth 保留上游成功及业务错误的状态码，返回 `{data, requestId}` 或 `{error: {code, message}, requestId}`。响应头的 `X-Request-Id` 与响应体一致。超时、不可达、重定向或无效响应返回 `503 BILLING_UNAVAILABLE`。

test/prod 经同环境 `BILLING` Service Binding 调用 `BillingInternal`。本地 dev 连接固定回环端口 8788。Billing 通过 Auth 的私有入口复核身份、团队角色或平台审计权限。详见[Worker 传输说明](../worker/README.md#billing-内网传输)。

## 产品客户端与团队历史

已取得中央会话的产品 Host 或 CLI 可以带 `Authorization: Bearer <access token>` 直接访问 Billing 公网的订阅、Credit 余额、Credit 流水和权益检查接口。Billing 通过 `AuthInternal` 的 `sessionScope: "ANY"` 核验会话与账务主体。浏览器账号中心继续使用同源 BFF，订单读取和管理走私有 `BillingInternal`。新接口不需要修改 Work 或 Club 的统一账号合同。

停用团队的当前 OWNER 和 ADMIN 可以在「订阅与账单」和「我的团队 → 套餐与账单」读取订单明细、订阅、Credit 余额与流水。控制台使用团队目录的状态保留所选账本。普通成员访问停用团队的账务返回 `403 TENANT_DISABLED`。停用团队无法主动购买、付款、退款或发起新的 Credit 预扣与直扣。Billing 继续处理已有预扣的结算与释放，以及验签通过的渠道支付与退款回调。当前 Billing v1 的订单数据包含支付和退款记录，独立发票需要后续的发票合同。

## 套餐资源与团队席位

套餐目录和订阅周期展示冻结版本的云同步容量、版本历史保留天数与团队席位数。团队两处账单入口共用席位卡片。团队活跃时，所有者和管理员可为活跃成员分配和回收席位。普通成员查看本人的席位状态。停用团队的所有者和管理员可读取席位快照。

同源转发接受 `GET /billing/seats`、`POST /billing/seats` 和 `POST /billing/seats/:userId/revoke`。路径均以 `/api/account` 为前缀，主体和权限由 Billing 核验。浏览器从 Auth 团队成员目录读取显示名、角色与脱敏显示所需的邮箱，Billing 保存用户标识。席位操作复用现有浏览器会话、CSRF 和幂等提交。

产品根据权益检查中的 `entitlements` 判断资源是否可用。团队已订阅且本人未获得席位时，`active` 为 true，`seatAssigned` 为 false，`entitlements` 为 null。
