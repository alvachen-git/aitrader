# S1-06 资金费周期与计算契约

核对日期：2026-11-30。仅覆盖主网已发现且未退市的 `xyz:NVDA / xyz:TSLA / xyz:AMD`；不是所有 HIP-3 DEX 的通用周期注册表。

## 官方依据

| 来源                                                                                                                    | 本实现采用的事实                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [Hyperliquid Funding](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/funding)                                  | 每小时支付；正费率多头向空头支付，负费率相反；实际支付以仓位数量 × Oracle × 结算费率计算。公式的 8 小时尺度与每小时支付需区分 |
| [XYZ Funding](https://docs.trade.xyz/perpetuals/mechanics/funding/)                                                     | XYZ 每小时结算；部署者参数进入公式。页面显示的当前参数可变，不作为本地常量                                                    |
| [Perpetuals info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) | `metaAndAssetCtxs` 的 `funding` 是当前资金费率；示例 `0.0000125` 与协议每小时基础利率一致。WS `activeAssetCtx` 提供同类上下文 |
| [XYZ Perpetuals](https://docs.trade.xyz/perpetuals/)                                                                    | XYZ 为线性永续，使用 Oracle 口径；名义价值与账户保证金不能混为一谈                                                            |
| [Tick and lot size](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)               | 数量按 szDecimals；价格五位有效数字、6−szDecimals 小数位，整数例外                                                            |

综合协议机制、XYZ 机制及 API 示例，将当前上下文 `funding` 解读为**已形成的当前每小时小数费率**。本地不会再除以 8，不会重复应用部署者 multiplier。以上属于接口与机制交叉核对，不等于已与某位用户的实际资金费账单对账。

本次文档的资金费上限描述存在差异：Hyperliquid 页面与 XYZ 页面列出的小时上限不同。该上限不用于本实现，既不截断接口费率，也不据此估算费用；实际参数及历史结算仍以协议/部署者后续核验为准。

## 数值与显示

- `ratePercent = funding × 100`，百分比仅用于展示。原始小数费率同时保留。
- 用户手动输入 Oracle 口径名义额 `N`，金额 `abs(N × funding)`；多头现金流为 `−N × funding`，空头相反。
- 示例：N=10000，funding=−0.00001，显示 −0.001% / 1h；多头条件收取 0.1 USD 等值，空头条件支付 0.1 USD 等值。
- 假设结算时仍持有仓位，且当时 Oracle 口径名义额及费率与输入/当前值相同。不是已经扣取或必将扣取的费用，不累计未来小时，不年化，不加入手续费或 Builder Fee。
- 名义额由用户手动输入，不读取余额自动填充，不用 Mark 代替 Oracle，不构造订单草稿；USD 等值观察不是保证金代币到账金额承诺。
- 费率 `null`/非法：不可计算；字符串 `0`：明确为零。未知周期仅保留原始费率，禁止条件金额。
- 周期仅对已核对的候选身份启用；未知市场/网络/退市项返回未确认。
- 当前市场上下文需新鲜（15 秒内）、来自本轮 WS，HTTP 基线完成且连接为 LIVE 或 SYNCING。盘口过期与资金费字段独立；连接断开、上下文过期或尚未完成交接时清除金额。

纯函数手算与正负/零/缺失/周期未知测试见 `tests/unit/estimates.test.ts`。页面回归见 `tests/e2e/observations.spec.ts`；合成用例不是真实结算证据。
