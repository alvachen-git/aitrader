# S2-03 订单标识、nonce、待确认意图与恢复交付

日期：2026-11-30（Asia/Shanghai）。状态：**S2-03 本地实现与合成验收完成**。已提供真实浏览器持久化及只读恢复基础；没有连接真实测试账户、签名、下单、撤单或资金操作，S2 交易闭环仍待后续工作包。

## 1. 已完成

- Web Crypto 生成独立意图 ID / 128-bit cloid；按测试网 signer 分配单调 nonce，考虑同毫秒、刷新、小幅时钟回拨及异常时钟。
- Web Locks + 严格持久性 IndexedDB 事务：nonce 与意图原子落盘，事务成功后才返回；存储失败/损坏、锁缺失时不退回内存，不重置高水位。
- prepared / unknown / open / partially_filled / filled / canceled / rejected / abandoned 生命周期。刷新与切账户保留未决意图，只有确实未跨越发送边界的 prepared 才能本地放弃。
- 独立、绑定账户作用域的测试网恢复 transport；按 cloid 状态、准确 DEX 未成交单、时间范围成交查询。固定测试网 `/info`，无写入/签名能力，无自动请求重试。
- 对账与持久化结果保护：unknownOid 不证明未发送；部分成交量不回退；重复成交去重；冲突、无效响应、分页停滞、迟到结果与断开明确处理。恢复提交失败直接报告，不重试成另一个状态。
- [恢复演练页](http://127.0.0.1:3150/recovery-lab)：真实 IndexedDB / Web Locks / Crypto，明确的合成账户和响应，独立演练数据库；公开首页增加入口。

设计、协议依据与边界见 [S2_RECOVERY.md](../../../S2_RECOVERY.md)。没有新增依赖或修改锁文件。

## 2. 如何运行和验证

交付时 3150 已运行本轮最终构建；直接打开 [恢复演练页](http://127.0.0.1:3150/recovery-lab)。3000 主网只读服务保持独立。

以后重新启动开发模式：

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev:testnet
```

已有 3150 服务时直接访问；切换模式前先停止对应旧服务。生产模式是 `./pnpmw build:testnet` 后 `./pnpmw start:testnet`，不要重建正在受测的生产包。

| 步骤                                 | 预期                                                         |
| ------------------------------------ | ------------------------------------------------------------ |
| 在合成账户 A 点击“建立本地演練意圖”  | 生成意图 ID、cloid、nonce；状态为本地已保存，尚未发送        |
| 点击“模擬已發送但結果未知”，刷新页面 | ID / nonce 不变，仍显示未知，不自动发送或清除                |
| 选择 unknownOid，执行模拟恢复        | 保持未知，新建按钮仍禁用；不出现“已失败可重发”               |
| 选择查询超时或来源冲突               | 保留未知及已知成交事实                                       |
| 选择部分成交，重复执行两次           | 显示 `0.25 / 1`，去重成交数仍为 1                            |
| 再选部分成交后取消                   | 显示取消，已知成交量继续为 `0.25`                            |
| 切到合成账户 B，再回 A               | B 不显示 A 的记录；返回 A 后原记录仍在                       |
| 两个同源标签同时建立意图             | 存储事务只准入一个待处理意图；另一标签需重读记录，新建被阻止 |
| 放弃尚未发送的意图，再建立           | 保留旧记录，nonce 递增，不复用；unknown 不提供放弃按钮       |
| 390 像素宽度                         | 标识折行、按钮可用，无页面横向溢出                           |

演练页默认只有本地合成数据，不需要钱包或测试币。不要将其阶段/成交量当作交易所真实订单。存储故障与同毫秒时钟注入由自动化测试复现，手动验证无需改浏览器设置或清空站点数据。

## 3. 检查结果

| 检查                       | 本轮最终结果                                              |
| -------------------------- | --------------------------------------------------------- |
| 格式、Lint、两应用类型检查 | PASS                                                      |
| 单元/契约测试              | **549 项 / 30 文件 PASS**，本包新增 45 项                 |
| 测试网浏览器测试           | **20 项 PASS，11.3 秒**，其中 8 项为恢复/存储/多标签/布局 |
| 测试网生产构建             | PASS，含 `/recovery-lab`                                  |
| 源码能力边界               | PASS，62 个生产 TS/TSX 文件                               |
| S1 应用/包文件             | 50 份与 S2-02 交付哈希相同                                |
| 历史原始公开 fixture       | 既有哈希契约测试通过                                      |
| 当前文档链接及交付文件哈希 | PASS                                                      |

最终 testnet-web Build ID：`muc5u5Htzhkt9IytMTnvq`。本轮没有重建主网应用、重跑 S1 浏览器整套或小时级观察；S1 源文件未变，仍运行原有服务。不将过去的 S1 浏览器结果计为本轮新通过。

浏览器首轮为 18 通过 / 2 失败：故障提示定位同时匹配 Next.js 隐藏的路由播报 alert，应用已正确阻止新增。改为限定 main 内的提示后通过；[首次诊断](initial-browser-diagnostics)保留错误上下文。后续恢复提交失败保护改动后，对最终构建重跑全部 20 项通过。Node 的 NO_COLOR / FORCE_COLOR 提示是测试进程颜色配置警告，页面控制台没有错误/警告。

复现：

```bash
./pnpmw format:check
./pnpmw lint
./pnpmw typecheck
./pnpmw test
./pnpmw check:boundaries
./pnpmw build:testnet
./pnpmw test:e2e:testnet
```

浏览器测试服务使用独立 3151 端口，自动关闭。专测本包可用 `./pnpmw exec vitest run tests/unit/s2-intent.test.ts tests/unit/s2-recovery.test.ts tests/unit/s2-recovery-reader.test.ts`，以及构建后 `./pnpmw test:e2e:testnet tests/e2e-testnet/recovery.spec.ts`。未执行远程 CI、commit、push 或部署。

## 4. 实际浏览器演练证据

时间：2026-11-30 20:07～20:12 CST。浏览器运行真实页面和本地数据库，恢复响应仍明确为 synthetic，不是交易所实测。

- 初始构建保存的未决意图，在最终构建重新加载后仍保留相同 ID / nonce。
- unknownOid 演练保持 unknown，待处理数量 1，页面性能条目中外部请求为 0。[未知状态记录](live-browser-unknown.json)
- 部分成交合成响应含重复行，合并为 `0.25 / 1`、一条成交；重复恢复后刷新保持相同记录。[部分成交记录](live-browser-partial.json)、[重载记录](live-browser-reloaded.json)
- 当前 origin 只有演练数据库，未创建正式执行库。没有真实账户查询、Exchange 请求或钱包调用。
- 1440 / 390 窗口无横向溢出；人工查看桌面与窄屏截图。控制台 0 errors / 0 warnings。[网络记录](live-browser-network.txt)、[控制台](live-browser-console.txt)

截图：[实际桌面](../../../../output/playwright/s2-03-live-desktop.png)、[实际窄屏](../../../../output/playwright/s2-03-live-mobile.png)、[自动化桌面](../../../../output/playwright/s2-03-recovery-1440.png)、[自动化窄屏](../../../../output/playwright/s2-03-recovery-390.png)。

## 5. 未解决与明确限制

1. **真实账户和交易恢复尚未实测。** 只读恢复 transport 已实现并用替身验证，当前 UI 仅演练源。实际测试账户、钱包签名、发送/撤单/减仓执行及真实网络未知结果将在 S2-04/05/08 联调。
2. **nonce 协调只在同源同浏览器生效。** 不协调其他设备、钱包官方页面或其他 dApp；也无法保证清除站点数据后恢复本地高水位。真实执行阶段需要重新验证时间/预览与签名条件。
3. **历史与浏览器存储有限。** fills 的历史窗口或同一毫秒饱和页可能无法完整恢复，明确保持 unknown；本地每账户 500 意图、每意图 10000 条成交事实满额时停止新增。历史归档/迁移/导出 UI 和存储被系统清除后的补救尚未实现，不自动删除未决数据。
4. **WS、取消执行竞态与完整双语交易 UI 后置。** 本包包含 REST 对账与重放去重；不代表 WS 重连、取消/成交竞争、真实签名验收完成。演练页繁中，正式双语界面在 S2-06。
5. **S2-02 未核实规则继续保留。** 小额 reduce-only 例外、strictIsolated、开仓许可、完整保证金/风险档位/费用尚未完成；本包 journal 不是绕过预览限制的提交接口。
6. **历史截图有证据缺口。** 首轮 E2E 沿用四个 S2-02 自动化截图文件名并重生成，旧字节在对应路径已不可用；旧 delivery 清单未改，不能再把这四个当前图片当作 S2-02 原图。S2-02 两张真实页面截图、原始 API 样本仍保留。已改为 S2-03 独立输出名称并记录[路径和哈希差异](historical-screenshot-note.json)。
7. **S1 正式验收仍为 28/31。** 既有 Standard 详细资料、MetaMask/Rabby 实机与规定时段长时证据缺口按[收尾清单](../../s1-07/CLOSEOUT.md)保留；已有币安连接成功不替代交易签名验收。

下一包是 **S2-04：测试网专用钱包签名适配**。本包文件、父证据、检查结果与截图哈希在 [delivery.json](delivery.json)。
