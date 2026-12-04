# S1-04 实现与检查报告

日期：2026-11-29。范围：V0.3 S1-04（钱包连接与账户 Reader）。本地实现，未提交、未部署。工程包已完成；真实扩展钱包和 Standard/Unified 账户仍未验收，不代表完整 S1 通过。

## 交付内容

- 新增 `/account` 只读诊断页，首页提供入口。显示钱包选择、当前地址、原始/有效模式、来源时间与状态、spot 余额、原生 DEX/XYZ 持仓和委托、当前合约原始额度。
- EIP-6963 多提供方发现与 legacy fallback。用户显式选钱包再连接，只有 eth_requestAccounts / eth_accounts / eth_chainId。处理拒绝、请求已挂起、超时、切账户、切提供方、chainChanged、扩展断开与页面隐藏/恢复；不加载公告图标或把提供方名称当作品牌认证。
- 账户 Reader 校验六类 HTTP 响应；固定主网 `/info`，显式查两个 DEX，不将 API agent 地址当主账户。错误、空清单、缺字段和无效行分开处理；数值保持十进制字符串。持仓和委托不按三个候选过滤，避免隐藏其他仓位。
- Standard 的逐 DEX accountValue/withdrawable 与 spot 分开；Unified 使用 spot 余额，不叠加逐 DEX accountValue。Portfolio Margin/legacy/default/未知模式降级；完整风险计算不在本包。额度数组方向仍未确认，仅显示原始顺序。
- AccountSession 先读取模式和 HTTP 基线，再交接到新代次 WS。两个 clearinghouseState、两个 openOrders、spotState、当前合约 activeAssetData；确认与第一份数据分开。周期核对、前台恢复与重连重新读取模式；模式变化先清空依赖数据，地址变化立即清空全部账户数据。
- 默认每 30 秒核对，超过 60 秒未更新标记 stale。隐藏时关闭连接/取消请求。错误来源可独立恢复，未成功的读取不变成“无资金/无仓位”。未带版本的账户源不接受并发晚到 HTTP 覆盖 WS；带 time 的账户状态拒绝旧时间。
- 将 S1-03 调度器抽为通用 WeightedReadScheduler，保留原公共接口；S1ReadScheduler 提供行情/账户共用的单队列、请求合并、290/分钟滚动预算和有限重试。正常七个账户查询权重合计 86，30 秒一次约 172/分钟，不含行情和重试。
- 地址、余额及会话只保存在客户端内存，不放 localStorage/sessionStorage、路由参数或共享代理。刷新后重新显式连接；本站断开不撤销钱包中的网站授权。

主要文件：[钱包控制器](../../../packages/hyperliquid-adapter/src/wallet/controller.ts)、[账户 schema](../../../packages/hyperliquid-adapter/src/account/schema.ts)、[Reader](../../../packages/hyperliquid-adapter/src/account/reader.ts)、[会话](../../../packages/hyperliquid-adapter/src/account/session.ts)、[账户 WS](../../../packages/hyperliquid-adapter/src/account/protocol.ts)、[共享调度器](../../../packages/hyperliquid-adapter/src/s1-reader.ts)、[诊断页](../../../apps/web/app/account/page.tsx)。未新增依赖或修改锁文件。

## 如何验证

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev
```

在已安装 MetaMask 或 Rabby 的浏览器打开 [账户诊断页](http://127.0.0.1:3000/account)，端口以终端输出为准。无需 API key、私钥或站内登录；没有扩展时页面明确提示且连接按钮不可用。

建议按顺序手动核对：

1. 未连接时不应有账户网络请求或权限弹窗。选择提供方，点“連接錢包（只讀）”；只应出现连接权限，不能出现签名、切链、转账或交易确认。
2. 拒绝连接后应能重试；多个扩展可明确选择。连接后核对地址、原始模式与数据来源。有效 Standard 分 DEX 显示余额；Unified 使用 spot；`default` 不推定为 Standard。
3. 对照已有账户的原生/XYZ 持仓和委托，检查原始数值及时间；XYZ 有单、原生无单时不得漏掉 XYZ。空清单仅说明本次来源返回为空，失败要保留对应错误。
4. 在扩展切地址，旧地址、余额和仓位立即清除，不能等待新请求完成才切换。本站断开同样清空。刷新页后需重新选择/连接，读取新的模式；不自动恢复地址缓存。
5. 切到后台后暂停读流，返回重新同步。手动“重新核對帳戶”可复核其他终端的模式变化。窄屏表格内部可横向滚动。

自动检查无需真实钱包、资金或网络账户查询：

```bash
./pnpmw check
./pnpmw verify:accounts
```

完整 check 包含格式、ESLint、TypeScript、单元/契约、既有公开证据、账户探针日志、源码只读边界、生产构建和 Playwright。浏览器测试使用模拟的 EIP-6963/1193 提供方及拦截的 HTTP/WS；需已安装匹配 Chromium，3100 端口空闲，结束后独立服务关闭。安装方法见 [README](../../../README.md)。

如需重新核对公开接口形态，可显式运行 `./pnpmw probe:zero-account`：固定官方文档的全零地址，20 秒有限观察，不接受用户地址参数、不连接钱包、不改模式、不操作资产。结果为 OBSERVED，随后 `verify:accounts` 验证形态；不把它当真实钱包通过。命令禁止在 CI 执行。

## 检查结果

环境沿用锁定版本：Node 24.22.3、pnpm 11.25.0、Next 16.4.6、React 19.3.1、TypeScript 6.0.3、Vitest 5.1.2、Playwright 1.65.1。

| 检查                                     | 结果            | 实际范围                                                            |
| ---------------------------------------- | --------------- | ------------------------------------------------------------------- |
| 单元/契约测试                            | PASS            | 15 个文件、227 项，含此前 174 项回归                                |
| 浏览器流程                               | PASS            | 7 项；原有 2 项 + 钱包/账户 5 项，全部使用明确模拟                  |
| lint、类型、源码边界                     | PASS            | 26 个生产文件，固定只读 HTTP/WS 与 provider 方法边界                |
| 生产构建                                 | PASS            | 首页、/account、/_not-found 静态生成                                |
| 公开 HTTP/行情证据                       | PASS            | 30 份 HTTP 样本及现有四份行情 WS 记录完整性/解析回归                |
| 账户真实接口形态                         | SHAPES_VERIFIED | 全零地址两次各 20 秒，14 次 HTTP、55 条 WS 入站；不等于真实账户验收 |
| 完整 check                               | PASS            | 2026-11-29 20:54（Asia/Shanghai）完整检查退出码 0                   |
| 真实扩展、真实 Standard/Unified、云端 CI | NOT_RUN         | 没有相应受测钱包/账户或远程 CI 证据                                 |

覆盖重点：

- 六类响应、缺失字段、异常数字、重复或跨 DEX 行、未知/旧/Portfolio 模式、原始额度数组不猜方向。
- 地址 A→B→A、20 次选择、旧 HTTP/WS 晚到、前台复核、模式改变时清空旧数据、全量委托替换、只确认订阅不算同步、无版本快照交接、带时间戳的旧状态拒绝。
- 某个 DEX 429/503/超时或 schema 失败不影响其他来源；错误不能变成空值/零；无效行保留提示。缺 pong 重连、源时间陈旧、取消/清理计时器与连接。
- 多钱包发现不产生请求、只连接所选提供方、拒绝后重试、提示待处理、超时、切账户与切链复核、断开后的晚到结果不可恢复旧地址、dispose 取消等待。
- 模拟浏览器中 Standard→Unified 切换后逐 DEX 余额展示消失，spot 为余额来源；default 显示限制；XYZ 失败显示 —/来源错误；桌面和 390 宽度可用，未发生签名或执行请求。

浏览器验证发现并修复了底层原生 fetch 的调用接收对象问题：Node 运行正常并不保证浏览器可用，最终绑定 globalThis，增加模拟原生接收对象的回归测试并实际重跑浏览器成功。早期浏览器测试还修正了 JSON import attribute 和 Next 路由 announcer 导致的 alert 定位歧义；这些不是通过跳过失败场景解决。

证据文件：[账户 schema/Reader](../../../tests/unit/account-reader.test.ts)、[会话故障](../../../tests/unit/account-session.test.ts)、[钱包](../../../tests/unit/wallet-controller.test.ts)、[浏览器流程](../../../tests/e2e/account.spec.ts)、[synthetic 数据](../../../tests/fixtures/synthetic/accounts.json)、[真实形态契约](../../../tests/contract/accounts.test.ts)。截图：[Standard 桌面](../../../output/playwright/account-standard.png)、[Unified 窄屏](../../../output/playwright/account-unified-mobile.png)；截图均为模拟账户，不是真实钱包截图。

## 真实接口形态证据

| UTC 窗口                                                                          | HTTP | WS 入站 | 最大订阅 | 结论                                                      |
| --------------------------------------------------------------------------------- | ---- | ------- | -------- | --------------------------------------------------------- |
| [12:41:38–12:41:58](zero-address/2026-11-29T12-41-38-581Z-8f1b4f1f/manifest.json) | 7    | 25      | 5        | 固定零地址响应可解码，模式 default/unknown，预期 DEGRADED |
| [12:48:49–12:49:09](zero-address/2026-11-29T12-48-49-466Z-87f6aae5/manifest.json) | 7    | 30      | 5        | 最终核心代码形态核对；11 个采集器/核心源码哈希一致        |

两轮请求均 HTTP 200；包含 userAbstraction、spotClearinghouseState、双 DEX clearinghouseState/frontendOpenOrders、当前 NVDA 的 activeAssetData。账户 WS 正常返回确认、两个 DEX 状态/委托和 activeAssetData，invalidFrames=0。default 不允许猜 spotState 参数，保留 HTTP spot 快照，因此只有五个订阅，整体 DEGRADED 是正确结果。

全零地址实际返回非零余额，不是假设中的空账户。首轮采集器最初把目录/说明命名为 empty-account；已更正工具和目录名称，保留原始日志字节与 hash。旧 manifest 的历史描述不能作为“空账户”的事实依据。

每份日志有来源、请求/频道、接收时间与 SHA-256；全零地址为公开文档示例，不含用户钱包或登录凭据。此证据未覆盖真实订单复杂形态、真实 Standard/Unified、spotState 的实际账户模式差异、扩展兼容性或真实断网；这些仍需 S1-07 补齐。交付源码/文档快照见 [source-hashes.json](source-hashes.json)。

## 未解决与后续工作

- 真实 MetaMask、Rabby 连接与拒绝/切地址证据，以及至少一个 Standard 和一个 Unified 已有持仓/委托账户尚缺；AC-14/AC-30 保持 NOT_RUN。模拟钱包命名不等于完成对应扩展的验收。
- `default` 有效语义、旧 dexAbstraction、Portfolio Margin 完整风险算法及 activeAssetData 两元素数组方向仍未确认；不转换为可开仓保证金、不计算全账户权益或清算风险。
- 无版本账户源采用每轮 HTTP→新 WS 的保守交接，会有短暂 SYNCING 和重建开销；每分钟 20 次连接限额可能使快速切换等待。长时间运行、真实故障与共享 IP 请求压力尚未验收。
- 本页仅账户诊断，公开行情仍用 S1-03 工具。S1-05 需将行情与账户放入正式交易页，复用 S1ReadScheduler 并统一整页 WS 生命周期；当前没有宣称行情+账户在同一正式页面的单连接验收完成。
- 完整双语、图表、市场路由与交易页布局属于 S1-05；VWAP/资金费观察工具在 S1-06；真实账户、长时/三时段观察和整页故障演练在 S1-07。没有提前实施交易阶段。

工作包结论：S1-04 PASS（工程交付），当前没有阻断本工作包交付的问题。完整 S1 的真实验收未完成，详见 [验收矩阵](../s1/acceptance-matrix.md)。
