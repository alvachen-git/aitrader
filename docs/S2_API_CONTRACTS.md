# S2 接口契约（S2-00 ～ S2-03）

核对日期：2026-11-30。对应 [S2 计划](../StockPerp_S2_Testnet_Development_Plan.md) 的 S2-00 ～ S2-03。

当前实现协议数据校验、公开测试网读取及独立的账户恢复只读适配器。下述交易结构是**纯数据契约**，没有签名器或 Exchange transport；通过 schema 不代表订单可提交、签名有效或风险校验通过。

## 1. 代码与范围

| 产物                                                | 职责                                           |
| --------------------------------------------------- | ---------------------------------------------- |
| `packages/execution-domain/src/contracts.ts`        | 严格出站结构、响应分类、恢复查询与 WS 事件结构 |
| `packages/execution-domain/src/environment.ts`      | 测试网常量、市场引用和缓存键                   |
| `packages/hyperliquid-testnet/src/http.ts`          | 固定测试网、分开的公开/账户恢复 Info 白名单    |
| `packages/hyperliquid-testnet/src/registry.ts`      | 测试网 DEX 槽位、资产索引、抵押币和元数据版本  |
| `tests/fixtures/synthetic/execution/responses.json` | 人工构造的订单、错误、部分成交及 fills 快照    |

`TestnetPublicTransport` 只接受 `perpDexs`、原生/XYZ `meta`、`spotMeta` 和四个候选市场的 `l2Book`，仍拒绝账户字段。S2-03 新增 `TestnetRecoveryTransport`，单独绑定测试网主账户，只允许 orderStatus / frontendOpenOrders / fills 恢复读取；页面仅使用合成演练源，尚未发出真实账户恢复请求。WS 和 Exchange 没有网络执行入口。自定义 URL、错账户和未知请求类型在发送前拒绝；不跟随重定向，不附带凭据，不自动重试。测试网端点来自[官方 API 说明](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)。

## 2. 出站契约：有意限制首版能力

| 契约                        | 本地约束                                                                 | 与完整协议的区别                                                                  |
| --------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `orderActionSchema`         | 单笔；`a,b,p,s,r,t,c`；GTC；`grouping:na`                                | cloid 在协议中可选，本项目要求提供；未开放批量、IOC、ALO、trigger 或 Builder 字段 |
| `cancelActionSchema`        | 单笔 `{a,o}`；`f` 仅允许 true 或省略                                     | `false` 不得序列化发送                                                            |
| `cancelByCloidActionSchema` | 单笔 `{asset,cloid}`                                                     | 字段不能写成 `{a,c}`                                                              |
| `executionEnvelopeSchema`   | action、nonce、签名结构、可选 expiresAfter                               | 不接受 vaultAddress；不生成或验证密码学签名                                       |
| `orderStatusRequestSchema`  | `{type,user,oid}`                                                        | oid 同时接受安全整数 ID 与 128-bit cloid；不存在 cloid 请求字段                   |
| `recoveryRequestSchema`     | orderStatus、按 DEX 的 frontendOpenOrders、未聚合 fills 与时间范围 fills | 由独立 scope-bound 恢复 transport 承接；公开 transport 仍拒绝账户请求             |

所有出站对象严格拒绝额外字段。价格、数量只接受正的规范化十进制字符串，不接受科学计数、前导零或小数尾零；这只是 wire grammar。整数 ID/nonce 限制在 JavaScript 安全整数范围，超界即拒绝，防止静默舍入。S2-02 已实现输入无损规范化、市场精度/名义额校验、持仓方向/模式约束和预览失效，见[草稿规则](S2_DRAFT_RULES.md)。真实测试网账户尚未接入，完整保证金、风险档位、费用与小额减仓例外保持待核对；预览不生成可发送动作。

请求字段与响应结构以[Exchange endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)及[Info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)为依据；本地限制不能表述成上游 API 不支持其他类型。

## 3. 响应与未知状态

`decodeExecutionResponse` 区分协议级拒绝、逐项响应和无法确认的响应。逐项响应原样保留 resting / filled / error 或 cancel success / error；不会把整个批次折叠为一个成功布尔值。响应类型或数量与预期不符、未来未知结果、缺失字段、危险整数等都归为 unknown。HTTP 成功由 transport 判断，业务结果另行判断。

`orderStatusResponseSchema` 保留 `unknownOid`；查不到订单不能证明此前发送未落地。部分成交样本保留原始数量、剩余数量和 open 状态，S2-03 已实现 REST 恢复的累计成交与去重，见[恢复设计](S2_RECOVERY.md)。未知订单状态仍可解析并标记 unknown，不套用已知终态。错误的原始字符串保留，不依据模糊文案推测订单已撤销。[错误响应说明](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses)

`executionEventSchema` 支持 orderUpdates 与 userFills，保留 `user`、`isSnapshot`、`tid`、`oid`、费用币种和 builderFee。`fee` 已含 builderFee；本层不求和。S2-03 已实现恢复读取的来源绑定、重放去重与持久化；WS 接入、REST/WS 统一对账与取消/成交执行竞态留在 S2-05。订阅确认不能充当订单数据。[WS 订阅](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)

## 4. 环境、标识和版本

- 主网 `MarketKey` 和只读 provider 不变；新增 `TestnetMarketKey` 在运行时拒绝 mainnet、错误 DEX 前缀和裸股票代码。
- Registry 必须获得四份测试网来源快照：DEX 列表、原生 meta、XYZ meta、spotMeta。它检查 endpoint/network 标签、请求类型、唯一来源、DEX/coin/抵押币身份及 schema。
- HIP-3 ID 使用原始 DEX 槽位和 universe 索引，保留 null；原生市场使用本次原生 universe 的索引，不假设 BTC 是 0。[Asset IDs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids)
- SHA-256 版本覆盖完整已解析元数据、DEX 槽位及抵押币资料，忽略接收时间和对象键顺序。无关元数据变化也可能保守地生成新版本，不追求最小失效范围。
- 缓存键是 `namespace + network + dex + full coin + assetId + revision` 的 JSON tuple。目前没有持久化缓存；盘口读取前验证引用，并在等待网络前固定键，防止调用方修改旧引用导致数据串位。
- 元数据异常使此次 Registry 不可用；未发现的候选不伪造 ID。市场存在、模式字段或盘口非空均不授予交易资格。

源码边界按 S1/S2 包检查导入、依赖、网络入口和签名原语；两者不能相互依赖。测试网页面另设 CSP，只允许本地和测试网 Info 的连接。静态检查是工程回归规则，不是对任意恶意代码的形式证明。

## 5. SDK 差异与延期事项

锁定的 `@nktkas/hyperliquid@0.33.3` 仍仅存在于旧 adapter；本次新测试网包不依赖它。核对了安装包的 `esm/transport/http/mod.js`、`esm/signing/_l1.js` 和 `esm/api/{info,exchange}/_methods`：HTTP transport 与 L1 signing 默认主网；完整 SDK 接受的订单类型比本项目首版多。后续签名接入必须独立测试网工厂和固定向量，不能直接沿用默认构造。

L1 动作和用户签名动作采用不同方案；Builder 授权不复用下单签名。S2-03 已验证 nonce 串行分配、地址作用域和同源跨标签持久化；签名序列化、有效期及钱包迟到结果留在 S2-04 验证。[Signing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing)、[Nonces](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)

费用方案仍为后续 S2-07：1 bp 对应 `builder.f=10` 和批准费率 `0.01%`。Builder 收费地址的 Standard/余额资格要求不等于限制所有交易用户。本包不提供收费授权 schema、签名或 UI；不得由本包测试通过推出收费验收通过。[Builder Codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes)

## 6. 样本与可重复验证

- 两批原始公开测试网样本位于 `docs/qa/s2-readiness/testnet-public/`；8 份原始 JSON 的字节数和 SHA-256 纳入契约测试，未覆盖或重新格式化。第二批未记录逐请求开始时间，测试适配使用批次开始时间作为下界。
- 交易响应 fixture 全部 synthetic；数字、标识和地址为人工示例，没有账户或成交实测含义。未保存可重放签名请求。
- 新适配器的真实公开读取证据单独放在 `docs/qa/s2/00-01/public/`，标注为重新序列化的已解析快照，与原始 HTTP 字节样本区别对待。
- 运行 `./pnpmw test` 验证契约与边界；`./pnpmw probe:testnet` 执行公开网络核对并生成新证据。真实签名/交易未执行。

协议骨架的历史结果见 [S2-00/01 交付报告](qa/s2/00-01/REPORT.md)；草稿校验历史见 [S2-02 交付报告](qa/s2/02/REPORT.md)；当前恢复实现和验证步骤见 [S2-03 交付报告](qa/s2/03/REPORT.md)。
