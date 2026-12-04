# StockPerp — 产品与技术开发规格书 V0.3 开工版

> **修订日期：2026-11-30（Asia/Shanghai，进度同步与 Builder 条件澄清）**  
> **规格状态：S1 工程候选版已实现；28/31 验收项通过，完整验收待收尾；S2-00/01/02/03 已实现，交易闭环待开发**  
> **产品：面向已有钱包和 Hyperliquid 使用经验交易者的美股永续专业 Web 终端**  
> **底层：Hyperliquid HyperCore + 已存在的 HIP-3 `xyz` 市场**  
> **首个交付：真实主网行情 + 现有账户只读查看的桌面交易页**

当前工程证据以 [S1 验收矩阵](docs/qa/s1/acceptance-matrix.md) 和 [收尾清单](docs/qa/s1-07/CLOSEOUT.md) 为准；后续任务见 [S2 测试网开发计划](StockPerp_S2_Testnet_Development_Plan.md)。以下首日/目录等设计描述保留其规划用途，不代表当前全部未实施。

## 0. 版本用途与已确认决策

本版依据 V0.2 规划书、2026-11-29 用户确认的目标用户及本次官方资料核查整理。它是后续开发的范围、顺序和验收基线；文档中的工作包和示例本身不代表已实施，也不构成真实交易授权。

V0.3 替代 V0.2 中的首阶段范围、任务顺序、接口表和相关验收条目。未来交易阶段继续遵守第 11 节的资金与签名边界，届时按最新协议补齐详细规格。

### 0.1 固定决策

| 项目 | V0.3 决策 |
|---|---|
| 首批用户 | 已有钱包及 Hyperliquid 使用经验，理解杠杆、订单簿和永续衍生品 |
| 核心产品价值 | 让股票永续的盘口、持仓成本、账户风险与盘外定价状态更容易理解 |
| S1 候选市场 | `xyz:NVDA`、`xyz:TSLA`、`xyz:AMD`；必须动态发现，存在不等于可交易 |
| S1 账户范围 | 当前连接的主账户；主要展示 `xyz`，并读取首个 perp DEX 作为对照；明确非全账户资产总览 |
| S1 环境 | Hyperliquid 主网只读；界面固定标注 Mainnet · Read only |
| S1 钱包能力 | 用户主动连接、读取地址、切地址、断开；无登录签名和交易签名 |
| S1 客户端 | 桌面优先；MetaMask、Rabby 的浏览器扩展作为首批受测钱包 |
| S1 语言 | 英文、繁体中文，核心标签、异常提示和风险说明均覆盖 |
| 技术选型 | TypeScript strict、Next.js App Router、React、Tailwind、shadcn/ui、Lightweight Charts |
| 协议封装 | 独立 Adapter；优先评估社区 `@nktkas/hyperliquid`，固定版本，不自行实现签名协议 |
| 业务后台 | Supabase/PostgreSQL 延后；S1 不引入站内账户、数据库和运营后台 |
| 商业模式 | Builder Fee 暂拟 1 bp；S1 仅说明拟议费率，不申请授权、不收费 |
| 阶段推进 | 按证据验收；主网只读、测试网交易、主网真实交易分别评估 |

### 0.2 V0.2 修订记录

| 编号 | 修订 | 对实现的影响 |
|---|---|---|
| R01 | `perpDexStatus` 当前文档和抽查返回为 `totalNetDeposit` | 移出交易启停判断；没有可靠状态时保留 unknown。[S2] |
| R02 | 增加 `userAbstraction`、`spotClearinghouseState` | Unified/Portfolio Margin 的余额与占用读取 spot 状态，不叠加逐 DEX 永续余额。[S1][S4][S5] |
| R03 | `openOrders` / `frontendOpenOrders` 显式传 `dex` | 避免默认首个 DEX 查询遗漏股票委托。[S1] |
| R04 | 修正价格精度校验 | 整数价格允许超过五位有效数字；非整数仍受有效数字和小数位双重限制。[S7] |
| R05 | 区分完整快照与事件更新 | S1 使用 `l2Book` 完整快照替换盘口；不按增量累加，不混用另一个 `l2` 差分频道。[S3] |
| R06 | 拆分连接、数据新鲜度与外部定价时段 | 不以“5 秒没有成交”认定断流，不以收到消息认定外部报价新鲜 |
| R07 | 删除臆定的 fill sequence 去重字段 | 使用协议返回的 `tid` 等字段设计并验证稳定键，处理初始快照与恢复重叠。[S1][S3] |
| R08 | 收紧 `activeAssetData` 的用途 | 用于合约相关额度、杠杆等返回；它不是用户完整费率查询接口。[S2] |
| R09 | 分开账户余额、可提现额与可开仓额度 | 不把 `withdrawable` 或 `total - hold` 自动改名为 available margin |
| R10 | 将可见性与交易能力分开 | S1 的任何市场均为只读；行情正常不产生 TRADE_ELIGIBLE 结论 |
| R11 | 重排开发依赖 | 先契约和证据，再工程、市场、行情、账户、界面；撤单和减仓并入后续首次交易闭环 |
| R12 | 更新 XYZ 文档入口 | 使用当前架构、机制与合约规格页面，不依赖旧 `sitemap.md`。[S10][S11][S12] |

## 1. 产品目标与阶段边界

### 1.1 产品目标

用户通过一个页面完成：发现候选股票永续 → 理解价格与深度 → 查看自身账户和现有委托 → 判断当前信息是否可靠。S1 验证这个观察与决策流程，S2 再增加交易闭环。

股票永续是现金结算衍生品，不表示取得股票所有权。页面必须区分合约成交价、标记价和预言机价；不将合约报价标注为 Nasdaq 实时现货报价。

商业验证与工程同时推进：由产品负责人组织 5–10 位目标用户试用，记录他们判断成本与风险的具体困难、复用意愿，以及对拟议 1 bp 附加费的接受理由。试用结论必须来自实际反馈。

### 1.2 阶段定义

| 阶段 | 交付目标 | 完成边界 |
|---|---|---|
| S1：只读验证 | 主网真实行情、钱包连接、现有账户只读、异常恢复 | 第 9 节工程验收通过；行情观察和真实钱包/账户证据齐全 |
| S2：测试网交易闭环 | 限价委托、撤单、reduce-only 减仓、超时恢复、费用授权验证 | 使用明确许可的测试钱包完成测试网验收；不视为主网股票交易证明 |
| S3：受控真实资金验证与内测 | 主网股票执行验证、IOC、TP/SL、对账、监控与运营准备 | 具备单独的真实资金测试许可、预算与计划；安全、合规和异常演练满足发布条件 |
| 后续产品扩展 | 更多市场、独立资产/资金费页面、偏好同步、后台与获客能力 | 根据试用结果排期，不自动追加到 S1 |

S1 预计 8–10 个工程工作日，观察窗口可能延长日历周期。该估算不包含交易实现、外部安全复核和合规结论，也不构成上线承诺。

## 2. 第一阶段范围

### 2.1 必须完成

| 功能 | S1 范围 | 用户可见结果 |
|---|---|---|
| 市场发现 | 发现 `xyz` 和三只候选市场；解析 ID、精度、保证金规则、抵押品引用 | 正确显示市场名称、规则及缺失原因 |
| 市场切换 | 三个候选入口；支持代码搜索和路由直达 | 切换后所有组件一致，不残留上一市场数据 |
| 价格与上下文 | Last、Mark、Oracle、盘口中价、资金费、OI、成交额 | 独立来源及单位；缺失显示 — |
| 图表 | 1m、15m、1h；HTTP 初始化与 WS 更新 | 有真实 K 线、加载态、空态和错误态 |
| 盘口与逐笔 | 当前市场 L2、累计深度、价差、最近成交 | 显示数据时间；空簿和过期簿有明确提示 |
| 观察工具 | 输入买/卖方向和拟交易数量，计算所见盘口内的 VWAP、相对中价偏移、深度覆盖 | 明确“观察估算”；没有下单动作或“保证成交”表述 |
| 资金费说明 | 展示当前费率及其周期；可按用户输入名义额计算单期条件估算 | 说明费率变化，不作为已发生费用或未来承诺 |
| 钱包连接 | 两种受测扩展钱包、选择提供方、连接、拒绝连接、切地址、断开 | 地址与只读状态清楚；全程不请求签名 |
| 账户读取 | 账户模式、对应来源余额、所覆盖 DEX 的持仓和未成交委托 | 数据范围、加载/错误/空状态清楚；不虚构全账户汇总 |
| 异常恢复 | HTTP/WS 失败、断网、切页、刷新、旧请求晚到 | 可解释降级，恢复后重新同步 |
| 基础质量 | 英文/繁中、桌面布局、窄屏可读、最小日志、自动化验证 | 可重复启动、测试、演示及定位故障 |

### 2.2 延后范围

S1 不实现签名、`/exchange` 请求、WS 交易 post、Builder 授权、下单、撤单、减仓、杠杆调整、保证金调整、账户模式切换、转账和桥接。已有仓位只读；界面持续提示本版本不提供仓位操作。

以下作为后续需求保留：BTC/ETH 产品入口、更多股票、手机专业交易布局、WalletConnect、子账户/vault/API agent 账户选择、完整历史成交与收益曲线、完整组合保证金计算、独立 Portfolio/Orders/Funding 页面、Supabase、站内签名会话、跨设备自选、管理后台、正式收费和收入对账。

不建设自有撮合、清算、托管、HIP-3 市场或预言机。S1 不采购或展示额外的美股现货实时报价。

### 2.3 页面与交互

- `/`：进入已发现的默认候选市场；没有候选时显示明确的不可用页面。
- `/trade/[dex]/[symbol]`：例如 `/trade/xyz/NVDA`。路由必须经 MarketRegistry 解析，不能直接拼接成协议资产标识。
- 顶部：市场选择、网络与只读标识、数据状态、语言、钱包。
- 中部：三种价格、合约规则、资金费、K 线；右侧盘口与观察估算。
- 底部：余额来源、账户模式、所覆盖 DEX 的持仓和未成交委托；附数据及风险说明。
- S1 不展示可点击的交易提交/撤单/平仓按钮。主钱包连接请求与任何签名请求在语义上严格分开。
- 股票市场不可用时保留对应已有持仓与委托的展示，避免隐藏风险。

## 3. 架构与工程约定

### 3.1 最小架构

```mermaid
flowchart LR
  W[Next.js 只读终端] --> M[Market / Quote Adapter]
  W --> A[Account Reader]
  W --> E[盘口与资金费观察估算]
  M --> H[Hyperliquid Info API]
  M --> S[Hyperliquid WebSocket]
  A --> H
  A --> S
  W --> C[钱包连接：只读取地址]
```

公共元数据可以做短期内存缓存；地址相关状态按 network + address 隔离，S1 不写数据库、不发送到共享公共缓存。只读链上查询不需要站内登录，连接钱包也不能作为未来后台身份认证的替代。

服务端若增加公开行情缓存，只代理明确允许的公开查询，不能实现任意目标 URL 或任意 `type` 的透传接口。S1 默认不引入共享的账户数据代理。

### 3.2 工程目录（设计基线，当前实现见 README）

```text
apps/web/
  app/page.tsx
  app/trade/[dex]/[symbol]/page.tsx
  components/{market,chart,orderbook,account,wallet,status}/
  lib/{config,i18n}/
packages/
  hyperliquid-adapter/src/{transport,schemas,markets,quotes,account}/
  domain/src/{types,decimal,precision,estimates}/
tests/{unit,contract,e2e,fixtures}/
scripts/                       # 只读取样与验收工具
docs/
  API_CONTRACTS.md
  DECISIONS.md
  qa/s1/
README.md
.env.example
pnpm-workspace.yaml
```

- 使用 pnpm workspace、TypeScript strict、Vitest、Playwright、ESLint 和格式检查；先保留两个有明确职责的 package。
- S1-01 核对所选 Next.js/SDK 的运行时要求后锁定 Node、包管理器与依赖版本；不将 V0.2 的 Node 下限直接视为所有依赖的共同要求。
- 社区 SDK 与官方 API 分开看待；业务组件只调用 Adapter。若只读 SDK 能力不足，可在 Adapter 内实现有 schema 校验的官方 HTTP/WS 只读调用，记录原因。
- 价格、数量、金额及费率保留十进制字符串，用 decimal 库计算。图表库需要 number 时仅在展示边界转换。
- 遵循 Lightweight Charts 的许可及署名要求；外部脚本和钱包依赖保持最小集合。
- S1 产物不引入 ExchangeClient、交易 transport 或 signer；不以一个浏览器环境变量作为唯一只读保护。

## 4. 修订后的接口契约

以下是开发所需的接口语义，不是已经通过项目合约测试的声明。S1-00/S1-02 将必要字段、缺失语义和样本固化到 `docs/API_CONTRACTS.md`。

### 4.1 环境与允许的请求

主网 REST 为 `https://api.hyperliquid.xyz/info`，WS 为 `wss://api.hyperliquid.xyz/ws`。S1 只允许第 4 节明确列出的只读查询及已验证的订阅、退订、心跳。

HTTP 的 POST 方法本身不表示资产写入；判断依据是 endpoint 和 payload。S1 禁止 `/exchange`，也禁止通过 WS `method: post` 发送 exchange 动作。钱包只允许连接与读账户所需方法，不请求 `personal_sign`、`eth_sign*`、交易发送或批量执行。

后续测试网环境独立配置，禁止把测试网资产 ID、地址状态和主网行情混入同一缓存。钱包的 EVM chainId 不是 HyperCore 主网/测试网的自动选择依据。

### 4.2 市场与行情 HTTP 查询

| type | 必要输入 | 使用方式 |
|---|---|---|
| `perpDexs` | `type` | 保留原始数组索引及 null 占位；定位 `xyz`，不先过滤后编号 |
| `meta` | `type, dex` | 保存 universe、marginTables、collateralToken；从原始 universe 顺序解析资产 |
| `metaAndAssetCtxs` | `type, dex` | 同一响应中的 universe 与 ctx 按索引关联；长度/字段不一致即降级，不错位拼接 |
| `spotMeta` | `type` | 将 collateralToken 索引解析为 token 元数据，不硬编码所有市场均为 USDC |
| `l2Book` | `type, coin` | 双边盘口快照；保留服务器 time；S1 先使用默认精度 |
| `recentTrades` | `type, coin` | 初始化最近成交和 Last；空结果表示暂无成交，不回退为 Mark |
| `candleSnapshot` | `type, req:{coin, interval, startTime, endTime}` | 近期 K 线；受服务保留窗口限制，不承诺任意历史 |
| `perpsAtOpenInterestCap` | `type, dex` | 显示 OI 上限提示；不单独推导所有方向的订单是否允许 |
| `perpDexStatus` | `type, dex` | 仅诊断净入金数据，不参与 S1 必需轮询或停牌判断 |

字段规则：

1. `metaAndAssetCtxs` 不提供最近成交价；Last 来自 recentTrades/trades，Mark 与 Oracle 来自对应上下文。
2. OI 原始数量与按价格换算的名义额分开标注；成交额、基础币成交量和盘口数量不能共用“成交量”单位。
3. `allMids` 在空簿时可能回退至最近成交价，不能作为“真实双边盘口存在”的证据；S1 不依赖它计算可执行价格。[S1]
4. 未发现、退市、元数据缺失、无法确认停牌分别表示不同问题。错误/空簿不自动等于停牌；没有 `isDelisted` 也不自动证明正常交易。
5. `HALTED` 只在有已验证、可追溯的停牌证据时设置。S1 可以显示 status unknown；查明可机器读取的停牌/限制来源是 S2 前的必要工作。

### 4.3 地址相关 HTTP 查询

| type | 必要输入 | 使用方式 |
|---|---|---|
| `userAbstraction` | `type, user` | 读取原始账户模式，不使用旧布尔 `userDexAbstraction` 代替 |
| `spotClearinghouseState` | `type, user` | Unified/Portfolio Margin 的余额与占用来源；Standard 现货余额单独标注 |
| `clearinghouseState` | `type, user, dex` | 持仓及相应永续状态；S1 显式查询 `dex:""` 与 `dex:"xyz"` |
| `frontendOpenOrders` | `type, user, dex` | 首选用于只读委托界面，包含触发单等前端需要的字段 |
| `openOrders` | `type, user, dex` | 基础未成交委托查询/交叉核查；不可省略 dex 后假定跨 DEX 完整 |
| `activeAssetData` | `type, user, coin` | 当前合约额度与杠杆等状态；方向数组语义经契约验证后再展示 |

账户模式原始值包括 `unifiedAccount`、`portfolioMargin`、`disabled`、`default`、`dexAbstraction`。[S1]

- `disabled` 对应关闭账户抽象的 Standard/Manual 路径；以官方模式说明、动作枚举及样本共同验证映射。[S5][S9]
- `default` 不硬编码为 Standard 或 Unified，保留原值；在有效模式不能确认时显示“模式待确认”。
- `dexAbstraction` 是旧模式；S1 仅识别和展示独立的已确认字段，不按 Unified 套用。
- 未知枚举值保留原始值并降级，不能让 schema 把整个页面变成空白。
- user 使用用户实际主账户地址；agent/API 钱包地址不能替代主账户地址。S1 不自动推断或切换子账户。

后续阶段接口登记：`userFills`、`userFillsByTime`、`orderStatus`、`userFees`、`fundingHistory`、`userFunding`、`maxBuilderFee`、`referral`。S2 接入前再核验其字段、分页和单位；S1 不为凑齐 V0.2 清单而实现它们。

### 4.4 S1 WebSocket 订阅

| 频道 | 参数 | 更新语义及范围 |
|---|---|---|
| `activeAssetCtx` | `coin` | 三个已发现候选的价格/资金费/OI 上下文；不是停牌判定来源 |
| `l2Book` | `coin` | 当前市场完整盘口快照，按时间更新替换 |
| `trades` | `coin` | 当前市场成交事件；去重并按事件时间排序 |
| `candle` | `coin, interval` | 当前市场与周期；同根 K 线更新，其余按开始时间去重 |
| `clearinghouseState` | `user, dex` | 所覆盖 DEX 的账户状态；按完整状态语义处理，不能重复累加余额 |
| `openOrders` | `user, dex` | 所覆盖 DEX 的当前委托；与 HTTP 快照做一致性恢复 |
| `spotState` | `user`，可选 `isPortfolioMargin` | spot 余额状态；按实际账户模式和验证过的参数订阅 |
| `activeAssetData` | `user, coin` | 当前合约额度；不能代替完整余额来源 |

默认一个页面会话复用一条 WS。市场、周期或地址变更时退订旧频道并废弃旧请求结果。S1 不同时使用重复的逐 DEX 与 allDexs 状态源；`allDexsClearinghouseState` 可在后续替换逐 DEX 流，但不会自动替代 spot 余额读取。

S1 使用快照型 `l2Book`，不实现差分 `l2`、压缩行情流和高频交易优化。订阅确认只代表已订阅，不等于行情已同步。[S3]

## 5. 数据模型与计算约束

### 5.1 市场身份与元数据版本

稳定身份为 `network + dex + coin`，其中 coin 保留完整 `xyz:NVDA`。原生 perp DEX 的内部名称统一用空字符串。

HIP-3 资产 ID 为 `100000 + perpDexIndex * 10000 + indexInMeta`；原生永续使用本 DEX 的 meta 索引。两个索引都从未经过滤的原始数组取得。[S6]

保存原始 marginMode/onlyIsolated 字段、marginTableId、collateralToken 与元数据 revision。归一化映射写入契约，不默认所有股票均逐仓或全仓。规则缺失或冲突时标记 unknown。

revision 只覆盖资产身份及规则，不将随时变化的 mark/funding 混入。revision 变化后重建映射，清除依赖旧规则的观察估算；未来订单草稿也需重新校验。

### 5.2 分离数据状态

每个源记录 `network`、`market/account key`、`receivedAtMs`、可选 `sourceEventAtMs`、`freshness` 和 `error`。

当协议没有提供原始价格更新时间时，`sourceEventAtMs = null`；不能把浏览器接收时刻当作预言机原始更新时间。交易、盘口、上下文、账户各自维护时钟。

市场状态拆成：

- `discovery`：found / missing / invalid。
- `dataHealth`：loading / live / stale / unavailable。
- `protocolStatus`：unknown / halted / delisted / 已验证的其他状态，附来源。
- `applicationCapability`：S1 恒为 read_only。

### 5.3 账户视图

账户状态至少包含以下独立对象，不使用一个通用 availableMargin 字段承接所有数值：

| 对象 | 内容与解释 |
|---|---|
| accountIdentity | network、address、原始账户模式、归一化模式、同步状态 |
| spotBalances | token、coin、total、hold、来源与采样时间；按 token 展示 |
| standardPerDexBalances | 仅对已确认 Standard 展示各 DEX 的账户价值及原始 withdrawable 标签 |
| positionsByDex | 各仓位的 coin、size、entryPx、unrealizedPnl、marginUsed、liquidationPx、杠杆类型；允许字段缺失 |
| activeAssetLimits | coin、方向、可交易数量/金额等已验证字段及来源；不当作全账户现金余额 |
| openOrdersByDex | dex、coin、oid、价格、剩余数量、方向及已确认的触发/委托类型 |
| coverage | 已查询的 DEX、成功/失败状态及未覆盖范围 |

Unified/Portfolio Margin 不把逐 DEX marginSummary.accountValue 叠加成总权益。S1 仅完整支持 Standard 与 Unified 的已验证只读展示；Portfolio Margin、旧模式和未知模式显示已确认的原始余额/持仓及“不支持完整风险计算”，不输出自算全账户清算价或可开仓金额。

某个 DEX 或 spot 请求失败时，显示对应来源不可用；不能用空数组或 0 伪装“无持仓/无资金”。多个账户源不是原子快照，显示同步时间差；切地址时立即清空旧地址展示。

### 5.4 精度与只读估算

- 数量小数位不得超过 `szDecimals`；价格为正数。
- 非整数价格最多五位有效数字，且最多 `6 - szDecimals` 位小数；整数价格不受五位有效数字限制。
- 精度用例必须包含 `123456` 合法、`12345.6` 非法，以及数量小数越界。[S7]
- 盘口买入消耗 asks、卖出消耗 bids；VWAP 只累计实际可见档位。数量超过可见深度时输出覆盖比例和“不足以估算全部数量”，不外推补齐。
- “相对中价偏移”明确使用同一快照的 bid/ask 中价为基准；仅单边盘口时不计算双边价差与中价偏移。
- 当前费率的单期估算与资金费历史/实际扣款分开。无法验证费率周期时仅显示原始值和待确认，不擅自年化。
- S1 不显示未经核验的“总交易费率”。拟议 Builder Fee 单独标注为未来产品政策；不能把 activeAssetData 当作完整费用来源。

## 6. 同步、故障与只读保护

### 6.1 连接与恢复

连接状态为 DISCONNECTED → CONNECTING → SYNCING → LIVE；失败转入 RECONNECTING。页面 LIVE 只描述连接/同步状态，不代表所有字段都新鲜或可以交易。

1. 启动先建立身份与 schema，读取 HTTP 基线，再接收并协调 WS 状态；使用可比较的事件时间及订阅代次阻止较旧快照覆盖新数据。没有可比较时间戳的源采用明确的快照交接策略，不以 HTTP 响应晚到就认定数据更新；交接未确认时保持 SYNCING 并重新核对。
2. 按官方格式发送 ping/pong；S1 初始参数为每 20 秒 ping、10 秒无 pong 则重连，均可配置。收到心跳不刷新盘口和价格时钟。[S13]
3. 退避基数 1、2、4、8、16、30 秒，加入随机抖动并将最终间隔限制在 30 秒内；恢复稳定后重置。
4. 重连重新订阅，并重新查询盘口、上下文、K 线缺口与账户/委托快照；同步完成前显示 SYNCING。
5. 地址、市场、周期变化使用新的订阅代次；旧代次的晚到响应直接丢弃。
6. 前台恢复和刷新重新查询 userAbstraction，防止用户在其他终端切换模式后继续使用旧解释。

### 6.2 各数据源的新鲜度

下表为产品初始参数，需经 S1 观察调整并留下决策记录，不是协议保证。

| 数据源 | 初始处理 |
|---|---|
| L2 盘口 | 超过 5 秒未获得有效新快照，停止观察估算并标记 stale；可发起限频 HTTP 重同步 |
| Mark/Oracle 上下文 | 超过 15 秒未收到上下文标记陈旧；收到新上下文也不证明外部参考市场处于开盘状态 |
| 最近成交 | 显示最后成交时间；长时间没有成交不单独触发连接故障 |
| K 线 | 按周期、最后事件时间与是否有成交解释；无成交不伪造新 K 线 |
| 账户与委托 | 初始、重连、切地址必查；活跃页面默认每 30 秒低频核对关键状态，超出 60 秒未成功核对则标记陈旧 |
| 元数据 | 默认 5 分钟缓存；市场解析失败/订阅拒绝时限频刷新；重连检查 revision |
| 外部定价时段 | 单独依据有版本的 XYZ 合约规格、日历和适用时区；无法确认时显示 unknown |

盘外状态不由浏览器本地小时或“周一至周五”粗略判断。S1 可以将尚未接入的权威时段信息显示为“未确认”并提供机制说明链接；不能以推测时段触发所谓正常交易状态。

### 6.3 限流与缓存

官方当前公布每 IP REST 加权预算 1200/分钟、最多 10 条 WS 连接、1000 个订阅及用户特定订阅最多 10 个不同用户，另有其他限制。[S8]

实现按查询权重调度、请求合并、429/超时退避。S1 的初始客户端目标为单活跃页面稳态低于 300 加权单位/分钟；实际权重表在 S1-00 核验，启动突发单独记录。共享 NAT 下多个页面仍可能共同触及限制，该目标不是容量保证。

不轮询每个 symbol 的全套账户数据；只有当前市场读取 activeAssetData。隐藏标签页暂停非必要轮询，恢复时重同步。性能/故障压力测试使用 fixture，不能对公共 API 无限制发压。

### 6.4 只读能力验收

- 依赖/import 审核确认业务入口没有交易客户端、签名器或服务端私钥。
- 浏览器网络记录、Node/服务端 transport 测试和钱包 provider spy 共同验证：无 exchange 动作、无签名或交易执行方法。
- WS 只允许已验证的 subscribe/unsubscribe/ping；任意其他方法默认拒绝。
- 仓库、构建产物、日志不包含私钥、助记词或有效凭据。公开行情日志与地址相关诊断分开；后者脱敏、最小化记录。
- 本地只读限制约束 StockPerp 交付物，不声称能够阻止用户自行访问公共协议或其他客户端。

## 7. 工作包、顺序与交付物

### 7.1 S1 工作包

各包均以代码/文档和验证证据交付。已有仓库远程与 CI 条件时采用小 PR；尚未配置远程时可先本地完成检查，不将“创建远程仓库”作为数据验证前提。

| ID | 任务与产物 | 前置依赖 | 完成条件 | 估算 |
|---|---|---|---|---|
| S1-00 | 接口契约与取样计划；API_CONTRACTS、DECISIONS、fixture 清单 | 本规格 | 关键接口/单位/模式映射有来源；未知项及期限明确 | 0.5 天 |
| S1-01 | 最小 monorepo、依赖锁定、只读 transport、检查脚本与 CI 配置 | S1-00 | 安装、lint、类型检查、测试、构建可复现；只读拒绝测试通过 | 0.5–1 天 |
| S1-02 | MarketRegistry、运行时 schema、公开 HTTP 取样 | S1-01 | 三候选动态发现；ID、规则映射及异常 fixture 验证通过 | 1 天 |
| S1-03 | 行情 WS、快照协调、时钟、退避与订阅隔离 | S1-02 | 行情初始化、市场切换、断线恢复通过；可启动采样观察 | 1.5 天 |
| S1-04 | 钱包连接与账户 Reader | S1-02、S1-03 | Standard/Unified 来源正确，未知模式降级；切地址和漏查 DEX 测试通过 | 1–1.5 天 |
| S1-05 | 单交易页、图表、盘口、账户栏与双语文案 | S1-03、S1-04 | 页面全部读取 Adapter 数据，路由/桌面/窄屏/双语验收通过 | 1.5 天 |
| S1-06 | 盘口与资金费只读观察估算 | S1-05 | 方向、十进制、深度不足、单边/陈旧盘口、费率周期用例通过 | 0.5–1 天 |
| S1-07 | 故障演练、真实只读验收与交付报告 | S1-00 至 S1-06 | 第 9 节用例及第 10 节证据完整；未测项不得写为通过 | 1.5 天 |

关键顺序：S1-00 → S1-01 → S1-02 → S1-03 → S1-04 → S1-05 → S1-06 → S1-07。可提前准备界面骨架及文案，但真实数据接入与验收仍遵守依赖。

### 7.2 两个阶段性演示点

- **演示 A（完成 S1-03）：** 运行取样工具或最小诊断界面，展示三个市场的身份、规则、三种价格、盘口和断线重同步。通过后继续账户与正式页面。
- **演示 B（完成 S1-07）：** 一个桌面交易页完成浏览、切市场、连接钱包只读查看、观察估算、切地址及故障恢复；展示与测试报告中的同一版本。

行情观察从 S1-03 开始，不等界面做完才采集。产品负责人同时组织试用，并确定目标地区、运营主体与后续合规评估安排；工程负责记录技术边界，不能自行宣告合规批准。

### 7.3 与 V0.2 工作包的对应

| V0.2 | V0.3 处理 |
|---|---|
| C00/C01/C02 | S1-01/S1-02/S1-03，并前置 S1-00 契约 |
| C03/C04 | 缩为 S1-05 单交易页 |
| C05/C06 | S1-04 连接与账户只读；站内 nonce auth 延后 |
| C08 | 仅只读观察部分进入 S1-06；订单草稿与交易门禁进入 S2 |
| C07/C09/C10 | S2 费用授权、下单、撤单与减仓；TP/SL 另行验收 |
| C11/C12/C13 | 必要状态与日志进入 S1，其余后置 |
| C14 | 各阶段独立验收，不用最终总验收替代 S1 证据 |

## 8. 第一天的具体执行任务

完成 S1-00，并在依赖与契约确定后开始 S1-01。首日交付应包含：

1. 在 API_CONTRACTS 中记录每个 S1 接口的请求、必要字段、字段缺失行为、网络和文档来源。
2. 保存新采集的公开原始响应与采集时间、请求参数、文件哈希；记录 DEX null 占位及 universe 原始顺序。
3. 建立样本目录，明确区分真实样本、脱敏样本和人为构造的异常 fixture；不将 Mock 标成主网结果。
4. 验证 `userAbstraction` 枚举与展示策略；列出需要测试者提供的 Standard/Unified 只读账户样本。
5. 决定并锁定 Node、pnpm、SDK、框架版本，建立只读 transport 和基础检查命令。

尚无现成测试者账户时，可以先用明确标注的 fixture 完成开发；真实账户覆盖记为待验，不能通过主动开仓或切换账户模式来制造测试条件。

可在后续明确启动工程时使用以下任务说明：

```text
阅读仓库根目录 StockPerp_V0.3_PRD_Tech_Spec.md。
本轮实施 S1-00 和 S1-01，产出接口契约、取样证据、最小工程和只读请求保护。
遵守第 4 节请求白名单；不调用 /exchange，不进行任何签名、授权或资金操作。
原始样本与构造 fixture 分开，未经验证的字段/枚举记为 unknown。
锁定依赖并提供启动、检查及取样命令；报告实际执行结果与未验项目。
本轮不提前实施 S2/S3。
```

## 9. 第一阶段验收矩阵

所有 S1 用例必须登记为 PASS / FAIL / NOT_RUN，并关联证据。fixture 用例通过不替代真实连接与账户验证。测试覆盖关键行为，不以覆盖率百分比代替正确性。

| ID | 场景 | 预期结果与主要证据 |
|---|---|---|
| AC-01 | 安装与启动 | 使用 README 和 lockfile 可从干净依赖环境启动；检查及生产构建成功 |
| AC-02 | 只读边界 | HTTP/WS/provider 记录无资产写动作、无签名；主动构造写动作在 transport 层被拒绝 |
| AC-03 | DEX null 占位、顺序及 universe 变化 | 索引映射正确，revision 改变使旧映射失效；fixture 单测 |
| AC-04 | 同名 symbol 位于不同 DEX | 不串市场、价格、路由和账户数据 |
| AC-05 | 候选缺失/退市/关键字段无效 | 有原因的不可用状态；不制造假行情或隐藏现有仓位 |
| AC-06 | perpDexStatus 仅含净入金 | 不据此显示正常开市或暂停；协议状态保持有证据的值 |
| AC-07 | Last/Mark/Oracle 缺失或不同 | 各自显示，缺值为 —；meta 不填充 Last |
| AC-08 | 新盘口快照删除旧价位 | 旧档位被替换；不因累加快照制造深度 |
| AC-09 | 重复、乱序成交与 K 线 | 无重复逐笔/重复 K 线；较旧事件不回滚最新值 |
| AC-10 | 5 秒没有成交，但连接与盘口正常 | Last 时间变旧，连接仍可 LIVE；不误报整体断流 |
| AC-11 | 盘口陈旧、空簿、单边簿 | 明示状态；对应价差/全量 VWAP 不可计算；估算停止或明确不完整 |
| AC-12 | WS 断开 30 秒、恢复或重复订阅 | 经 SYNCING 恢复；未同步字段不标正常；没有重复订阅泄漏 |
| AC-13 | 连续切市场/周期 20 次，旧请求晚到 | 最终所有组件仍属于当前选择；订阅数量回到基线 |
| AC-14 | 钱包连接、拒绝连接、多个扩展 | 正确选择钱包和地址；拒绝后恢复可操作；没有签名弹窗 |
| AC-15 | 钱包 A 切 B、断开、刷新 | 旧地址内容立即清除；晚到 A 响应被丢弃；刷新重读模式 |
| AC-16 | Standard 的两个 DEX 有不同余额/仓位 | 分 DEX 展示并标注；未混为统一可用保证金 |
| AC-17 | Unified 有 spot 余额及多 DEX 持仓 | 余额来自 spot；逐 DEX 余额不重复计入；额度与余额区分 |
| AC-18 | Portfolio Margin/default/旧模式/未知枚举 | 有明确限制说明，不默认 Standard，不输出未经验证的风险指标 |
| AC-19 | XYZ 有委托而原生 DEX 无委托 | 显式 dex 查询发现 XYZ 委托；触发单字段正确显示或明确缺失 |
| AC-20 | 单个账户请求超时/429/无效响应 | 显示该来源失败，不写 0 或“无仓位”；退避并可恢复 |
| AC-21 | 精度和估算方向 | 整数六位价格例外通过；买卖取正确一侧；decimal 结果与手算 fixture 一致 |
| AC-22 | 拟交易量超过可见盘口 | 报告覆盖比例与不足；不产生伪造全量成交均价 |
| AC-23 | 费率为正/负/缺失，周期未确认 | 方向与说明正确；缺失不按 0；不把估算显示为已扣费用 |
| AC-24 | 盘外/节假日来源不完整 | 显示 unknown 与机制说明；不凭浏览器时区猜开盘 |
| AC-25 | HTTP 与 WS 快照竞态、重连缺口 | 旧响应不覆盖新数据；状态/历史缺口可解释，避免伪造连续性 |
| AC-26 | 英文/繁中切换 | 核心文案无遗漏，数字值和估算结果不随语言改变 |
| AC-27 | 1440×900、1280×800、390×844 | 桌面完整可操作；窄屏无关键文字截断，行情/账户可访问 |
| AC-28 | 至少连续 60 分钟正常观察 | 无持续订阅/内存泄漏，记录重连、数据年龄、请求权重及错误；异常有解释 |
| AC-29 | 美股交易时段、盘外、周末各一窗口 | 各至少 30 分钟真实公开数据样本；记录时段依据，不把一次快照当稳定性证明 |
| AC-30 | 真实钱包与真实只读账户 | MetaMask/Rabby 连接证据；至少一个 Standard、一个 Unified 账户核对，覆盖已有持仓或委托 |
| AC-31 | 可复现与证据完整性 | 样本有来源/时间/hash，Mock 单独标记；报告列出实际版本、命令、结果与未测项 |

AC-16 至 AC-20 的边界情况可先由 fixture 验证；AC-30 的真实账户核对另行完成。没有合适账户时保持 NOT_RUN，不以 fixture 抵消。

建议实现的检查脚本：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:e2e`、`pnpm build`。S1-01 定义其具体内容；本文件不声称这些命令当前已存在或已通过。

## 10. 交付证据与第一阶段完成标准

### 10.1 交付目录

```text
docs/qa/s1/
  REPORT.md                  # 版本、环境、结论、已测/未测、问题
  acceptance-matrix.md       # AC-01 至 AC-31，逐项证据链接
  captures/                 # 脱敏截图与连接/异常演示
  observations/              # 时段样本、数据年龄和请求预算汇总
tests/fixtures/
  public/                   # 真实公开响应及 provenance
  synthetic/                # 明确标注的构造异常
  account-redacted/          # 经脱敏的账户契约样本
```

每份样本的 provenance 包含环境、endpoint/频道、请求参数、UTC 采集时间、必要时的事件时间、来源类型、文件 hash 和脱敏说明。地址样本不进入公开演示日志，不保留签名或密钥。

制定初版时仅完成规划评审和少量主网只读抽查：曾取得三个候选的元数据、NVDA 盘口及 perpDexStatus 返回。该事实不计为 AC-28 至 AC-30 的通过证据；工程阶段必须重新采集并归档。

### 10.2 验收结论

- **S1 工程候选版：** 自动检查和可用 fixture 场景已通过，但真实钱包/账户或时间窗口仍可能 NOT_RUN。
- **S1 验收通过：** AC-01 至 AC-31 全部 PASS，报告可复现，阻断性问题已关闭；任何被接受的范围变更必须先修订本规格。
- **产品试用结论：** 独立记录用户对观察流程和 1 bp 的反馈，不以技术通过替代产品价值验证。

第一阶段 Definition of Done：目标用户在只读终端里能够查看真实候选市场，正确理解三个价格和盘口，连接现有钱包查看范围明确的账户/委托，并在切市场、切地址和断网后得到一致且可解释的状态。

S1 验收通过仅完成只读阶段。后续签名、交易、收费及对外发布按对应阶段另行推进。

## 11. 后续交易阶段必须保留的约束

本节为后续规格的固定边界，不是 S1 工作包。

1. **首次交易闭环同时包括限价下单、撤单和 reduce-only 减仓。** 不能先让用户开仓，再把管理仓位能力留到未来版本。
2. **网络与身份隔离。** 签名账户、实际查询账户、network、dex、coin、assetId、规则 revision 全链路一致；修改杠杆、模式、保证金分别是独立动作。
3. **订单恢复。** 稳定 clientIntentId/cloid 用于追踪；不能仅凭 cloid 推定请求天然幂等。请求超时后先核查 orderStatus/openOrders/fills，未知状态不自动以新 ID 重发。
4. **执行语义。** IOC 需保护价和盘口深度；reduce-only 不增加反向仓位；提交成功、挂单、部分成交、完全成交和取消申请分别建模。
5. **TP/SL。** 核对 grouping、reduceOnly、标记价触发和执行条件；触发不等于按该价格成交。
6. **成交去重与费用。** 处理 userFills 的 isSnapshot；稳定键包含环境、账户、coin、time、tid，必要时结合 oid，并验证部分成交。API 的 fee 已包含 builderFee 时不得再次相加。[S1][S3]
7. **收费授权。** 拟定 1 bp 对应订单 builder.f=10、授权费率 0.01%；主钱包授权并读取实际上限。上述 Standard 模式及至少 100 USDC perps account value 条件针对 Builder 收费地址，不是全部交易用户；启用前重新核验。[S14]
8. **费用来源。** 协议费、deployer 影响、用户等级/优惠和 Builder 附加费分别核对；授权不足或收费地址异常不静默改价。实际收入用协议成交/官方对账来源复核。
9. **秘密与会话。** 不托管用户私钥；登录会话与交易签名分开。引入数据库时再实现 nonce、域绑定、过期时间、RLS 和后台权限验证。
10. **真实资金与发布。** 测试网不保证同名股票合约存在。主网股票执行需单独预算、计划和许可；对外交易上线前完成适用地区、运营主体、营销表述、安全复核、监控与应急降级评估。

## 12. 待决事项与解决时点

| 待决事项 | 负责人 | 最迟解决时点 | 暂时处理 |
|---|---|---|---|
| SDK/Node/框架具体版本与所需接口支持 | 工程 | S1-01 | 固定验证过的版本，记录缺口；不无审查追最新 |
| default 账户模式的有效语义、方向数组与缺失字段规则 | 工程 | S1-04 | 保留原值/unknown，不据此计算资金或额度 |
| Standard/Unified 真实只读测试样本 | 产品负责人提供可用测试者，工程核对 | S1-07 | fixture 可开发，真实验收保持 NOT_RUN |
| 可靠的市场暂停/限制状态来源 | 工程 | S2 交易门禁实现前 | S1 只读并显示 unknown，不用净入金代替 |
| XYZ 时段、节假日与公司行动的机器可读来源 | 工程与产品 | S1 确定展示策略，S2 前解决依赖的交易规则 | 提供来源链接和未确认状态，不自动判定 |
| 完整费用与账户风险算法 | 工程 | S2 订单摘要前 | S1 展示已确认字段，完整合计不输出 |
| 用户是否认可专业终端价值与拟议 1 bp | 产品负责人 | S1 试用结束后的范围复盘 | 记录真实反馈，不先假设收费成立 |
| 目标地区、运营主体、营销及数据许可 | 产品负责人及外部专业人员 | S1 启动评估，对外真实交易前完成 | 不将英文/繁中或非托管视为许可结论 |
| 部署平台、域名、后台及收费地址 | 产品与工程 | 受控部署/收费前 | 不作为本地只读开工前提 |

## 13. 官方来源与维护

以下为 2026-11-29 整理本版时使用的来源。接口与规则可变化；实施时以官方维护的文档和实际响应为准，记录差异，不静默迁就错误字段。

- [S1] [Hyperliquid Info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)：账户模式、委托、成交、行情查询等。
- [S2] [Perpetuals Info](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)：元数据、永续状态、activeAssetData、perpDexStatus。
- [S3] [WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)：频道参数、快照/事件、tid 与 spotState。
- [S4] [Spot Info](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot)：spot 元数据及 spotClearinghouseState。
- [S5] [Account abstraction modes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)：不同模式的余额语义。
- [S6] [Asset IDs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids)：HIP-3 和原生资产 ID 规则。
- [S7] [Tick and lot size](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)：数量、价格及整数例外。
- [S8] [Rate limits and user limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)：请求权重与 WS 限制。
- [S9] [Exchange endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)：账户模式动作、交易及授权；S1 不调用。
- [S10] [XYZ Architecture](https://docs.trade.xyz/architecture/)：XYZ 与 HyperCore 职责。
- [S11] [XYZ Mechanics](https://docs.trade.xyz/perpetuals/mechanics/) 及 [Discovery Bounds](https://docs.trade.xyz/perpetuals/mechanics/discovery-bounds/)：价格来源与盘外边界。
- [S12] [XYZ Specifications & Schedules](https://docs.trade.xyz/perpetuals/specifications-and-schedules/)：合约规则及时间安排入口。
- [S13] [WS timeouts and heartbeats](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/timeouts-and-heartbeats)：连接保活协议。
- [S14] [Builder Codes](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes)：费用单位、主钱包授权及收费地址条件。

社区 SDK 候选为 [nktkas/hyperliquid](https://github.com/nktkas/hyperliquid)；官方参考 SDK 为 [hyperliquid-python-sdk](https://github.com/hyperliquid-dex/hyperliquid-python-sdk)。本次未锁定其发行版本，版本与许可证核查属于 S1-01。

[S1]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint
[S2]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
[S3]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions
[S4]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot
[S5]: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes
[S6]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids
[S7]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size
[S8]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits
[S9]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
[S10]: https://docs.trade.xyz/architecture/
[S11]: https://docs.trade.xyz/perpetuals/mechanics/
[S12]: https://docs.trade.xyz/perpetuals/specifications-and-schedules/
[S13]: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/timeouts-and-heartbeats
[S14]: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes
