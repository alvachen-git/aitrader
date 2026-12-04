# S1-07 账户订阅回执修复

日期：2026-11-30（Asia/Shanghai）。范围：本地只读账户解析、订阅确认、回归与验收记录。

## 问题与修复

用户 17:24:56 补图确认 Binance Wallet 已连接，原始模式为 `unifiedAccount`、有效分类 unified、余额来源 spot；同时出现 `DEGRADED · 訂閱 6 / 確認 5` 和 `INVALID_ACCOUNT_FRAME`。页头证据见 [最小化记录](user-screenshot-172456.json)。原图未复制进项目，没有恢复被遮挡的地址或记录财务数值。

生产请求为 `spotState` + `isPortfolioMargin:false`；2026-11-30 的实际主网回执使用 `ignorePortfolioMargin:false`。旧解析器将严格的出站 schema 同时用于入站回执，拒绝后者字段，因而漏掉第六条确认。spot 数据帧仍可能刷新，所以余额/持仓能显示与同步状态异常可以同时发生。

[官方订阅文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)当日仍列 `isPortfolioMargin` 请求参数；本次用有限主网取样确认实际回执，不把文档描述当成实测结果。公开零地址重现见 [修复前取样](zero-address-before.json)：09:27:12.961–09:27:22.981 UTC，收到 6 条回执，其中 spot 回执触发 `ZodError / unrecognized_keys`。该地址不代表真实测试者或 Unified 账户，也不保证空余额。

实现改动：

- 入站回执增加已观察到的默认形态；出站 schema、只读请求白名单保持原范围。
- 用地址、频道、DEX/coin 和支持的参数匹配回执；以原请求身份去重，兼容默认字段省略与两种回执形式，不重复计数。
- 不把 `isPortfolioMargin` 与 `ignorePortfolioMargin` 任意取值视为同义；矛盾参数、错误地址/DEX/coin、取消回执不会补足确认。收到确认也不能代替首份数据。
- 合成账户与终端测试改用实测回执形态。之前 mock 原样回显请求，既有零地址模式探针又只订阅 5 条、未包括 spot，这两处共同漏掉了问题。旧证据按原版本保留。

## 检查结果

环境：Node 24.22.3、pnpm 11.25.0、macOS arm64 / Chromium。依赖及锁文件未变。生产构建 ID：`e2qzQNgGUvGWdYfEj8xX3`。当前仓库无提交，补丁版本以 [文件哈希](source-hashes.json) 定位。该快照及检查记录保持交付时原貌；后续用户确认和当前文档哈希见 [复测确认](user-confirmation-2026-11-30.json)。

| 检查                 | 结果与范围                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------- |
| 缺陷复现             | 新真实回执契约测试先在旧解析器上失败，错误字段为 ignorePortfolioMargin                      |
| 单元/契约            | PASS：21 文件、331 项；含实际 6 条回执重放、参数/身份隔离、确认去重与 Standard/Unified 状态 |
| 类型、Lint、格式     | PASS：全工程                                                                                |
| 生产构建             | PASS：上述构建 ID                                                                           |
| Chromium 普通回归    | PASS：29 项，10.3 分钟；币安 Unified 页面验证 6/6、spot 来源、无 INVALID_ACCOUNT_FRAME      |
| 主网修复后取样       | ACKS_VERIFIED：公开零地址 6/6 确认，0 解析/传输错误；仅 10 秒响应形态验证                   |
| 历史证据与边界       | PASS：30 份公开样本、既有观察/零地址/终端档案离线复核、41 个生产文件只读边界                |
| 修复后的真实币安账户 | USER_REPORTED_PASS：用户确认 LIVE、6/6，INVALID_ACCOUNT_FRAME 消失（仅同步复测）            |

完整浏览器输出见 [回归日志](browser-regression.log)，分项结果见 [检查记录](checks.json)。本地 3000/account 返回 HTTP 200，现有开发服务保持运行。

修复后取样：09:35:47.343 UTC 开始，使用当前生产 socket 工厂、出站策略、解析器和确认匹配函数，见 [原始回执记录](probes/2026-11-30T09-35-47.343Z.json)。只保存公开零地址回执、频道数量和错误摘要，未保存账户数据帧内容，没有读取用户地址或操作真实钱包。

历史档案校验输出会保留先前失败调试样本的 FAIL/INCOMPLETE；校验通过表示档案与原判定一致，不把旧失败改成通过。先前两个小时观察、干净依赖重建和公开断线实测属于原构建 `0-qy1C_Jog5eT2dEIDpbk`；本补丁没有重跑小时观察或干净安装，不能称为新版本的小时验收。

## 复现命令

在项目根目录运行：

```bash
./pnpmw dev
```

已有开发服务时刷新 [账户诊断页](http://127.0.0.1:3000/account) 并重新选择币安钱包连接。等待 `LIVE · 訂閱 6 / 確認 6`，确认错误消失、原始模式仍为 `unifiedAccount`、来源仍为 spot，既有持仓/委托继续显示。每 30 秒复核时短暂 SYNCING 是原有行为。

自动检查（分项执行，不与使用同一构建的其他长时浏览器观察并行重建）：

```bash
./pnpmw test
./pnpmw typecheck
./pnpmw lint
./pnpmw format:check
./pnpmw build
./pnpmw test:e2e
./pnpmw verify:fixtures
./pnpmw verify:observations
./pnpmw verify:accounts
./pnpmw verify:terminal
./pnpmw check:boundaries
# 显式主网形态取样：固定公开零地址、10 秒、无地址参数、禁止 CI
./pnpmw exec node --import tsx scripts/probe-account-acks.ts
```

## 剩余验收

- 本次币安 Unified 同步缺陷已由用户复测确认关闭（回复“是”）；记录为用户亲自核对，不称为开发者直接操作真实钱包。此次回复没有新增余额/持仓/委托对照。
- Standard 对照“一致”的原回报保留，但钱包/原始模式/非空条目细节仍缺；MetaMask/Rabby 实机证据尚未补齐。
- 前一张 BTC 持仓/两笔委托与 xyz:NVDA 持仓图，按连续补图上下文关联 Unified，未通过被遮挡地址独立比对。Unified 模式由本次页头直接确认。
- 核心交易时段与周末窗口仍未完成；AC-14 / AC-29 / AC-30 保持 NOT_RUN，S1 仍为工程候选版。

完整记录见 [真实账户登记](../real-accounts.json) 与 [S1 验收矩阵](../../s1/acceptance-matrix.md)。没有新增交易权限、发布或部署。
