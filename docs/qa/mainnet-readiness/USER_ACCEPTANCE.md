# 主网稳定性与真实账户验收

本轮使用 3160 主网预览。执行顺序：公共行情长测通过 → 新版真实账户只读核对 → 准备小额测试。旧版 3000 的人工核对继续保留，不能替代本版验收。无需为验证新增订单、持仓、充值或修改账户模式。

## 1. 公共行情验证

打开 http://127.0.0.1:3160/trade，页头必须显示“主网 · 预览”。切换 BTC / NVDA / TSLA / AMD，查看图表和盘口。NVDA 等为 Hyperliquid 股票永续，不是美股现货报价。

工具命令（使用已经构建并运行的预览包）：

```bash
pnpm_config_verify_deps_before_run=false ./pnpmw exec node --import tsx scripts/observe-testnet-experience.ts --network mainnet --url http://127.0.0.1:3160 --seconds 7200 --scenario steady
pnpm_config_verify_deps_before_run=false ./pnpmw exec node --import tsx scripts/observe-testnet-experience.ts --network mainnet --url http://127.0.0.1:3160 --seconds 1800 --scenario two-tabs
pnpm_config_verify_deps_before_run=false ./pnpmw exec node --import tsx scripts/observe-testnet-experience.ts --network mainnet --url http://127.0.0.1:3160 --scenario recovery
pnpm_config_verify_deps_before_run=false ./pnpmw exec node --import tsx scripts/observe-testnet-experience.ts --network mainnet --url http://127.0.0.1:3160 --scenario background
```

输出写入 `output/playwright/market-stability/` 各自带时间的目录。`runStatus=COMPLETE` 只表示运行结束，必须同时查看 `qualityStatus=PASS`。不足两小时的 smoke 不能代替长测；`recovery` 使用固定 30 秒断网、60 秒页面冻结及刷新/切品种流程，不以 `--seconds` 作为故障时长。

`background` 会临时启动独立空白 Chromium 配置，保留浏览器原生可见性，验证后台 30 秒暂停查询及回前台恢复；不读取用户现有浏览器或钱包。单标签页请求峰值按文档生命周期统计，另存跨刷新的总峰值；页面重载不会抹去总请求证据。

人工快速核对：两个标签页先选同品种，再选不同品种；切前后台并关闭其中一个；让浏览器断网 30 秒后联网。断网期间不能保持可信 LIVE；恢复需收到新盘口，不能只看到旧 LIVE 文字。页面冻结是浏览器级验证，不等于电脑系统休眠或实体手机验收。

判定：初次与切品种在 15 秒内恢复；正常时段各市场 LIVE 时间占比至少 99.5%，单次异常不超过 10 秒；断网/冻结恢复后 15 秒内收到恢复时刻之后的新盘口并 LIVE。正常可见长测的行情渲染 P95 ≤150 ms；故障注入及后台恢复按恢复耗时验收，原始渲染计时仍保留。同品种回收后堆增长不得超过起始值 30% 或 32 MiB 中较大者。无未处理页面错误、非预期 429、漏记请求、连接泄漏，不增加请求预算或陈旧门槛来通过测试。

双标签关闭验证同时记录页面关闭和浏览器目标销毁，再验证剩余页的新盘口与 LIVE；这证明页面及其连接归属已释放，不把浏览器级证据说成已抓包确认 TCP FIN。无头双标签会保持同时可见，实际后台暂停另由 `background` 场景验证。

## 2. 真实账户只读核对（长测通过后）

本轮公共行情长测已通过，用户已授权只读核对。2026-12-04 本站已确认 Binance Wallet 连接成功，读到 Unified 资金及四市场记录。用户随后提供 `https://app.hyperliquid.xyz/trade` 并回报同一钱包已连接；官方页及已知本站标签的工具读取均超时，开发者直接双页核对未完成。以下区分本站已观察和用户反馈，当前没有 OBSERVED_MATCH。

最新用户验收：2026-12-04 回报“检查过了，没问题”，整体记为 **USER_REPORTED_MATCH**。可继续小额测试准备，不再等待浏览器恢复来记录此项反馈。用户没有提供逐项结果，下表保留开发者直接观察的覆盖范围；其中 NOT_RUN 不否定用户的整体确认，也不据此补填未测试的模式、非零仓位或账户生命周期。真实订单测试仍未运行。

使用现有主网账户，由用户本人连接钱包。只请求地址连接，不出现 Mainnet 交易授权或签名。与 [Hyperliquid 官方应用](https://app.hyperliquid.xyz/) 选择同一账户、DEX 和市场，记录两边读取时间；完整地址只用于现场确认，不写入公开报告。

| 核对项         | 方法                                                              | 当前结果                                                                |
| -------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 账户模式       | 记录实际 Standard / Unified；不为验收修改模式                     | 本站 Unified 已观察；官方 NOT_RUN                                       |
| Standard 资金  | 对照对应 DEX 的 withdrawable；原生 DEX 与 XYZ 分开                | NOT_RUN                                                                 |
| Unified 资金   | 对照 Spot USDC total、hold、total − hold；不加各 DEX accountValue | 本站算术 PASS；官方 NOT_RUN                                             |
| 本站可用额     | 本地预留单独列出；保守可用额不是全账户总资产或最大杠杆购买力      | 本站可读；两边对账 NOT_RUN                                              |
| 持仓           | 核对完整 coin、方向、数量、入场价；PnL 标明行情和时点             | 本站四市场零仓位；官方 NOT_RUN；非零仓位缺少覆盖                        |
| 当前及历史委托 | 用订单标识现场匹配，检查价格、数量、状态与已撤销记录              | 本站 BTC 一笔挂单，XYZ 三市场无挂单；四市场已撤销历史可读；官方 NOT_RUN |
| 成交及费用     | 用成交标识匹配，检查价格、数量、手续费及费用币种                  | 本站四市场可读；官方 NOT_RUN                                            |
| 拒绝连接后重试 | 不残留错误账户或交易授权                                          | NOT_RUN                                                                 |
| 断开、刷新     | 旧账户内容清理；不自动授权，不自动发送                            | NOT_RUN                                                                 |
| 只读断网恢复   | 陈旧状态如实显示，联网后重新核对                                  | NOT_RUN                                                                 |
| 切账户         | 仅在有另一现成账户时验证，旧账户数据不得混入                      | NOT_RUN                                                                 |

最近成交最多 2,000 笔，不能用缺少更早历史判定“漏单”，也不能把它称为完整账户历史。没有已有仓位、委托或成交时写明缺少覆盖；另一账户模式或钱包不可用时保持 NOT_RUN。

相同源事实使用精确小数；官方页面舍入按显示精度对照。金额或状态不一致先重新读取，区分时间变化与字段口径；无法解释的差异标 FAIL。不要为了匹配页面而改交易事实或放宽资金校验。

账户原始明细只在本地现场查看；共享报告只保存账户别名、模式、市场、核对项和结论。必要临时核对材料放已忽略的 `.local/acceptance/`，不加入仓库；通用诊断导出不增加账户明细。用户亲自确认记 USER_REPORTED_MATCH，开发者直接比对记 OBSERVED_MATCH，不互相替代。

## 3. 用户回报格式

```text
日期与时区：
钱包名称：
新版页面：3160 / 主网 · 预览
账户别名与实际模式：
核对市场：
资金来源、余额、占用：一致 / 差异 / 无条件核对
持仓、当前委托、已撤销、成交、费用：分别填写
连接拒绝、断开、刷新、离线恢复、切账户：分别填写
是否出现交易签名或授权请求：否 / 是（立即停止）
```

无需提供私钥、助记词、完整签名或钱包密码；无需复制完整地址与全部账户金额到聊天。完成后导出页脚诊断，用于确认网络、preview 模式及实际观察时间；未发生的交易计时应保持无样本。
