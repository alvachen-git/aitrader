# 测试网交易闭环（S2-05 / S2-06 / S2-08 实时恢复）

本轮承接用户“继续开发，直到可以下单再给我测试”。开发范围扩展到测试网会话授权、执行器和可操作页面；不代用户签署授权或执行真实订单。

## 运行与用户操作

入口：[测试网交易](http://127.0.0.1:3150/trade)。开发模式：项目根目录运行 `./pnpmw dev:testnet`。若 3150 已有服务，直接使用已启动入口，勿重复启动。生产构建预览用 `./pnpmw build:testnet` 后运行 `./pnpmw start:testnet`。

1. 连接币安扩展或 Binance App 扫码。账户数据只从 Hyperliquid 测试网读取。
2. 阅读并勾选 30 分钟会话授权；点击“啟用測試網交易”，在钱包核对 `HyperliquidSignTransaction`、`Testnet`、`StockPerpTest`、会话地址和有效期。
3. 选择 BTC / xyz:NVDA / xyz:TSLA / xyz:AMD。可点击买一/卖一填入限价，手动填写数量，点击“核對並預覽”。本轮每单 10–100 测试 USD；保守资金检查按限价和标记价中较高者计算整笔金额，并预留费用，不宣称算出了完整清算或组合保证金。股票必须满足下述 XYZ 检查；AMD 的元数据如要求逐仓，需已有相应设置，本站不会代为修改。
4. 在预览核对方向、价格、数量、费用、账户现有保证金模式与杠杆，点击“確認送出測試網訂單”。全仓与普通逐仓均可沿用；提交前设置发生变化要求重新预览，不自动修改设置。限价跨过对手报价可能立即成交。
5. 挂单可直接撤销；持仓可“填入減倉草稿”，核对反向、价格与数量后提交。大于 100 USD 的仓位分次减少，小于 10 USD 的尾仓暂在官方测试网处理。
6. 连接后“訂單同步”显示 `LIVE · 2/2`。订单推送自动触发查询，更新委托、持仓、成交数量和费用；不必一直手动刷新。“更新帳戶 / 查詢恢復”保留作主动补查入口。刷新后重新连接同一账户也会恢复记录；不会自动重新授权或发送订单。

用户必须已有可用测试网账户及测试 USDC。钱包连接不代表已有测试币；不要为了本站测试向主网转入真实资金。官方测试网入口由页面提供。本应用不领取水龙头、不转账、不调整账户模式或杠杆。`disabled` / `unifiedAccount` 为明确支持的账户模式；`default` 等未知值保持限制。

页面按账户模式显示资金来源：Standard 使用当前 DEX 可提取额；Unified 使用 Spot USDC 总额扣除占用的保守可用额，完全不使用单 DEX 余额。未知或失败的查询显示“未知”，不当作 0。若真实可用额不足，请核对连接地址、资金所在账户与占用，再点击“更新帳戶 / 查詢恢復”。本应用不将该保守可用额当作最大杠杆购买力。

“Already claimed mock USDC”只表示曾领取，不能证明当前余额不足。已领取且有可用资金的账户无需重复领取。[官方测试网水龙头](https://app.hyperliquid-testnet.xyz/drip)与[领取说明](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet)仍供尚未有测试币且符合资格的账户使用。

## 签名与会话

旧的直接钱包 L1 路径仍保留原域 `Exchange / 1337 / Agent.source=b`，不要求钱包添加虚构网络。交易页面采用正式的 `approveAgent` 用户签名：钱包当前网络作为 `signatureChainId`，独立的 `hyperliquidChain=Testnet` 防止跨 Hyperliquid 环境使用；钱包确认后，随机生成的会话密钥签署正确的测试网 L1 域。[官方 Exchange](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint#approve-an-api-wallet)、[官方签名实现](https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py)

- 名称固定为 `StockPerpTest valid_until <到期毫秒>`，最长 30 分钟。重新授权会替换同名会话，包括其他标签页/浏览器的同名会话。
- 主钱包只签一次明确的测试网会话授权；后续每笔订单仍要求页面预览和确认，撤单也要求点击。
- 会话 key 在独立 `wallet/session-agent.ts` 内生成，只存在当前页面内存，不导出、不上传、不保存到浏览器存储、日志或证据。断开、账户/网络变更、离开页面或到期使其不可用并释放引用；JavaScript 不承诺物理内存安全擦除。
- 断开或刷新是本地销毁，不是假称撤销交易所授权。交易所授权到期前仍可能存在，可在官方测试网管理；页面明确说明。
- 交易所 API agent 授权并不限制到 BTC 或 100 USD；这些限制由本应用执行，不能当作链上权限限制。
- 钱包签名拒绝/超时不发送授权；授权发送后响应未知，仅查询 `extraAgents`，不重新发送。每次订单/撤单前再次确认该 agent 的地址、名字和有效期仍匹配。
- 独立官方 Python SDK 0.23.0 生成的过期 2023 年批准样本验证链 56 的签名结果，与 TypeScript 实现逐字一致。只使用公开测试密钥标量 1；不构成真实授权证据。

## 执行、存储与恢复

唯一写入端点固定为 `https://api.hyperliquid-testnet.xyz/exchange`，拒绝自定义 URL、重定向、未知动作、额外字段、主网审批和过期信封；只发一次 POST。只有 `/trade` 的 CSP 放行测试网 Exchange，其他页面保留原有权限，S1 仍只读。

浏览器 IDB 按实际 signer 分开保存 nonce 高水位与最小订单记录；随机 agent 轮换后，仍能按主账户查询所有旧 signer 的记录。主账户级 Web Lock 串行化授权、下单、撤单和恢复，跨标签重复操作立即拒绝。保存失败先阻止发送。保存意图 → 生成签名 → 持久化发送边界 → 最终身份检查 → 一次发送；明确尚未进入 transport 的失败可记本地作废，进入 transport 后失败一律保留未知。

恢复记录不保存私钥、签名、可重放请求或 SDK session key。订单解析 outer / item 错误，HTTP 200 不等于成功。响应未知、`unknownOid`、接口失败不会自动成为拒单；未知开仓阻止新的开仓，但不阻塞独立撤单及经过新持仓核对的 reduce-only 管理操作。未知减仓仍阻止重复减仓。

撤单有独立持久化记录，不依赖盘口、费用查询或开仓资金条件；发送后根据 orderStatus 核对 canceled / filled，保留部分成交。REST 成交记录按稳定键去重，费用不重复累加；查询/状态冲突保留未知。已核对的成交费用按币种精确汇总，支持负费用（返佣），不将 builderFee 再加一次。

## 2026-12-01：实时订单与异常恢复

仅 `/trade` 放行固定测试网 WebSocket：`wss://api.hyperliquid-testnet.xyz/ws`。使用当前主账户订阅 `orderUpdates` 和 `userFills`（`aggregateByTime:false`），不传 agent 地址或 dex。两个订阅确认加上一轮完整 REST 核对后才显示 LIVE；LIVE 表示同步健康，不保证行情可交易或订单一定成交。[官方订阅契约](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)

- 推送是补查信号。`orderStatus`、对应 DEX 的未成交订单及成交明细共同决定本地结果，WS 的 snapshot/delta 不直接累计金额。重复、乱序、重连重放及 WS/REST 重叠不会重复计算。
- 密集消息合并，正常后台核对起始间隔至少 8 秒，每轮最多恢复一条本地订单或撤单记录；按事件相关性与上次核对时间安排，跨旧 signer 公平补查。积压会继续分轮处理，并显示同步降级。没有事件时每 30 秒兜底补查。显示用市场元数据缓存最多 60 秒，预览和提交仍重新读取规则、余额及持仓。
- 每 5 秒 ping；10 秒订阅未确认或 45 秒未收到任何消息即重连，使用带抖动的指数退避，上限约 30 秒。重连后先补查。读取失败退避重试，只读恢复每轮有 12 秒超时；限流、未知 ID 或证据冲突保留未知，不重发交易。[官方心跳](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/timeouts-and-heartbeats)
- 用户操作优先于后台恢复；账户级锁协调多个标签页的交易与本地记录变更。断开、换账户/网络、离开页面时关闭旧订阅并中止读取；旧连接的迟到结果不能更新新账户或新市场，旧快照不能覆盖较新的用户操作结果。
- 终态与完整成交明细核对后停止日常逐单轮询；对应订单收到新事件仍重新核对。历史记录仅存在本机浏览器，清除站点存储会丢失本站恢复记录。交易所委托列表仍可读取，清除浏览器存储不会取消实际订单。

官方 REST 预算为每 IP 每分钟 1200 权重；本地合并、显示缓存和分轮处理降低重复读取，但不承诺覆盖同 IP 的其他应用/标签页流量。高频成交、大量历史成交分页或持续限流可能推迟补查，页面保留降级状态与主动补查入口。[官方限流规则](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)

自动化、真实只读订阅及用户真实撮合验收分开登记，见[实时恢复交付报告](qa/s2/realtime/REPORT.md)。本次交付是零 Builder 费的测试网工程版本；S2-07 收费与未完成的实机验收不计作完成。

## 交易范围与限制

- BTC 开仓：GTC 单笔限价、10–100 USD、沿用 cross 或普通 isolated、Standard 或 Unified；精度、账户身份、资金、费用、最新元数据与盘口复核。限价偏离 mark 超过 20% 拒绝，过期预览失效。移除早期实现的 cross-only 限制；[官方保证金规则](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining)支持普通逐仓，开仓初始保证金按标记价及杠杆计算。本页以较高价格的全额预留覆盖 1 倍杠杆条件，交易所仍作最终风险判断。
- Unified 的余额与占用来自 `spotClearinghouseState`，按 collateral token index 与 USDC 名称共同核对，以 `total - hold` 作保守开仓资金检查。不得再用 `min(spot.total, dex.withdrawable)`，因为 [官方账户模式说明](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)明确单 DEX 余额对 Unified 没有意义。重复记录、异常占用或不匹配抵押币拒绝；缺少 USDC 记录视为 0；查询失败不回退到 DEX 余额。此值不是最大杠杆购买力，不解释方向额度数组，不累加 DEX accountValue。页面与提交校验共用同一资金解析器。
- XYZ 候选新开仓改为满足下述公开检查后允许用户提交测试限价单，交易所最终决定是否接受。已有支持候选市场的委托可撤销；已有持仓仅在规则、方向、数量和抵押币均能核对时减仓。`strictIsolated`、未知模式、非 USDC 抵押及小额尾仓保留限制。
- S2-07 Builder 收费未开启，永远不附加 builder。主网交易、转账、模式/杠杆调整、IOC、市价、TP/SL、vault 和对外部署没有实现。
- 2026-11-30 用户提供 Chrome / Unified 的 BTC 挂单、撤单、成交与持仓回显截图；两笔订单的 canceled / filled 已通过测试网 Info 只读核对，见[实测记录](qa/s2/05-06-user-acceptance/USER_ACCEPTANCE.md)。真实减仓、部分成交恢复、刷新恢复和 Binance App 交易仍待验，不能把 BTC 的部分通过记为全阶段完成。
- `BOOK_ONE_SIDED` 表示只有买盘或卖盘，单边盘口不等于交易所停牌。测试网有元数据不保证有可成交的报价，也不能把测试报价当真实美股行情。

## 2026-12-01：XYZ 条件开仓

用户继续开发指令下，将此前的 BTC-only 白名单扩展为三只 XYZ 候选的本地预检路径；这不是确认交易所开市的接口。每次预览及提交前均重新读取账户、元数据与盘口，并以固定 `dex:"xyz"` 查询 `metaAndAssetCtxs`、`perpDexLimits`、`perpsAtOpenInterestCap`。不使用 `perpDexStatus` 的存款统计推断暂停状态。[官方 Info 契约](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)

- 元数据与注册表整份规范化比较，避免 universe 重排、费率、下架或模式变化产生旧资产 ID；contexts 数量与市场顺序必须一致。
- 已下架、单边/空盘、过期行情、未知/严格逐仓模式不通过；普通逐仓与全仓仍按元数据及账户实际设置校验。
- 公开检查从最早请求开始计时，15 秒失效；标记价相对 oracle 偏离超过 20%、限价相对账户或公开 mark 偏离超过 20% 均限制开仓。这些百分比是本应用测试策略，不冒充协议阈值。
- 在上限名单中的市场不新开仓；以最坏新增敞口检查数量上限、当前市场美元 OI 上限和整个 XYZ 的美元 OI 上限。全 DEX OI 使用所有 contexts 的 `openInterest × markPx` 精确求和。检查不是原子快照，也不能阻止其他交易者抢先占用额度，最终仍以交易所为准。
- 费用使用用户 maker/taker 中较高的非负费率，应用 HIP-3 倍率：`scale < 1 ? 1 + scale : 2 × scale`。未知倍率或超出已知 0–3 范围停止；不扣 growth/referral/aligned 折扣，作为保守费用预留，非最终成交费。Builder 始终为 0。[官方费用公式](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees)
- 公开接口未提供独立可靠的停牌标志或 oracle 源更新时间；页面明确这一限制。新开仓通过的是本地可查条件，可能仍收到交易所拒绝；outer/item 拒绝存为 rejected，未知响应保留 unknown，均不自动重送。[HIP-3 停止与结算机制](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals)
- XYZ 公开开仓检查失败不阻断撤单，也不被强加到 reduce-only。减仓仍核对最新持仓、方向、数量、模式、精度、费用和最低金额。跨市场缓存、撤单资产 ID、订单恢复均保留 `xyz:` 完整身份。

浏览器回归是合成钱包与模拟接口；真实公开数据和用户实际撮合分开记录，见 [XYZ 报告](qa/s2/xyz-opening/REPORT.md)。BTC 的历史真实成交不计作 XYZ 验收。

2026-12-01 用户已完成 xyz:NVDA 真实测试网限价提交及挂单回显，截图与只读 orderStatus 均确认 open。股票成交、撤单和减仓仍待验，见[用户验收补充](qa/s2/xyz-user-acceptance/USER_ACCEPTANCE.md)。
