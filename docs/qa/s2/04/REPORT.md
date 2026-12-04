# S2-04 交付报告：测试网钱包签名适配

日期：2026-11-30（Asia/Shanghai）。**工程实现与离线、模拟验证完成；真实币安扩展 / App 签名验收未完成。** 没有签署真实订单或提交 Exchange 请求。下一包为 S2-05 限价下单、撤单和 reduce-only 减仓执行器。

## 1. 实现结果

- 新增独立测试网钱包适配：EIP-6963、币安扩展 `binancew3w.ethereum`、legacy 注入、币安 App QR；S1 只读 provider 和页面未增加签名能力。
- 严格测试网 L1 消息：固定 Exchange 域 / chainId 1337 / source=b；订单、reduce-only、oid/cloid 撤单采用确定字段顺序；nonce、expiresAfter、账户与完整市场上下文参与绑定。拒绝额外 Builder、vault、非规范金额及主网消息。
- 签名前后检查钱包账户和网络，恢复签名地址比对；拒绝、取消、超时、切账户/链/钱包、预览或规则变化、页面销毁后晚到结果作废。每个 provider 同时只允许一个底层请求，结果只在内存中消费一次。
- 新增 `/wallet-check`：清晰预览无交易用途的检查消息，显式连接、勾选说明后才请求签名；支持取消等待及错误提示。此页不读取交易所个人账户，不连接现有订单预览的提交入口。
- QR 桥接两端白名单、origin/source/channel 校验、SDK frame 内存 Storage 与日志禁用、断开销毁中继；CSP 对父页与 frame 分别限域，Exchange 继续阻止。

实现约定和官方来源详见[签名设计](../../../S2_SIGNING.md)。社区 SDK 固定 `0.33.3`，币安 provider 固定 `1.1.13`，标准签名恢复库固定 `viem 2.58.8`；包锁已更新。

## 2. 如何验证

本轮已启动 [钱包检查页](http://127.0.0.1:3150/wallet-check)。端口已有服务时直接打开，不要重复启动。

需要重启时，在运行该服务的终端 Ctrl+C，然后：

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev:testnet
```

用户最小配合项只有三步：

1. 选择币安扩展或 App 扫码并连接。扫码用币安 App 的钱包扫一扫。
2. 勾选说明，点击“簽名檢查（不下單）”。核对钱包弹窗应为 `StockPerp Wallet Check`，内容说明不下单、不授权资产，包含本站 origin、账户、随机 challenge 和有效期。
3. 自行选择批准或拒绝。批准后应显示“簽名檢查通過，簽名地址一致”；拒绝应显示明确提示。扩展和 App 各记录一次结果即可，不必提供地址、金额或完整签名。

无需测试币，无交易或费用授权。该检查只证明 EIP-712 v4 与签名地址兼容性，不代表真正的 Exchange / Agent 订单签名已验收。用户不需要测试 nonce、恢复演练或开发者内部状态机。

## 3. 检查结果

| 检查                     | 最终结果                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------- |
| 官方 Python SDK 离线对照 | 6 组通过；action hash、EIP-712 digest、确定签名一致，主网与无过期时间反例不同          |
| 单元 / 契约              | 609 项、32 个文件通过；本包新增 60 项                                                  |
| 测试网浏览器整套         | 31 项通过，32.8 秒；本包新增 11 项                                                     |
| 格式 / Lint / 类型检查   | 通过，类型检查覆盖两个应用                                                             |
| 源码能力边界             | 72 个生产 TS/TSX 文件通过；只开放两个指定密码模块的指定导入，Exchange transport 仍禁用 |
| 测试网生产构建           | 通过；新增 wallet-check 和 wallet/binance 路由                                         |
| 桌面 / 窄屏              | 1440 / 390 像素无横向溢出，截图人工查看                                                |
| S1 应用与业务包          | 50 份文件与 S2-03 交付哈希一致                                                         |
| 父包历史截图             | S2-03 的 8 张文件哈希均保持一致；本包采用独立 s2-04 输出路径                           |

最终 testnet-web Build ID：`tIlQWdK-VX1hXH5J3cB8s`。证据：[单元测试](unit-tests.txt)、[浏览器测试](browser-tests.txt)、[类型](typecheck.txt)、[Lint](lint.txt)、[边界](boundaries.txt)、[构建](build.txt)、[格式](format.txt)。未重新构建或重跑 S1 浏览器整套，不把过去的 S1 浏览器结果计为本轮新通过。

浏览器覆盖：模拟扩展成功/拒绝/不支持/取消/切账户/切链/断开/刷新，使用真实 ECDSA 验证；官方 Binance SDK 的真实加密 relay 协议接收合成手机批准与拒绝响应，取消关闭连接、移除 iframe。模拟中无真实钱包或外部 HTTP，未写入签名或账户 session。

首轮浏览器为 28 通过、3 个扫码用例失败：断言等待 5 秒不足以覆盖 SDK 的中继探测；同时真实页面发现 CSP 未列全 SDK 中的四个探测域名。补全明确域名、禁用 SDK frame 调试日志、按其探测时长调整等待后，最终整套通过。首次诊断见 [initial-browser-diagnostics](initial-browser-diagnostics)。另在接入真实币安命名空间时，类型检查发现 host 类型不匹配，修正后构建和双应用类型检查通过。

开发者复现：

```bash
./pnpmw format:check
./pnpmw lint
./pnpmw typecheck
./pnpmw test
./pnpmw check:boundaries
./pnpmw build:testnet
./pnpmw test:e2e:testnet
```

单测重点文件是 `tests/unit/s2-signing.test.ts`、`s2-wallet-binding.test.ts`、`s2-boundaries.test.ts`；页面专项为 `tests/e2e-testnet/signing.spec.ts`。测试网浏览器服务用 3151，自动关闭。构建前应停止正在运行的测试网 dev/start 服务，避免共用 `.next`；本轮只操作任务自身 3150 进程，没有操作 3000 服务。

## 4. 实际浏览器检查

最终构建在 3150 打开：桌面和窄屏无溢出，未连接时签名按钮不可用。真实 Binance relay 可生成 QR，点击取消后 iframe 消失、localStorage/sessionStorage 长度均为 0，未请求用户真实签名。[检查记录](live-browser.json)

真实中继探测期间 `nbstream.binance.click` 一次返回 `ERR_CONNECTION_CLOSED`；SDK 仍成功生成 QR。浏览器另有同源 allow-scripts / allow-same-origin iframe 的原生提示。不是 0 控制台告警，见[实际控制台](live-browser-console.txt)；frame 用途是会话生命周期拆卸，不宣称隔离同源恶意代码。该检查未扫描手机、未获取真实账户、未批准签名，不能计作 App 真实签名通过。

截图：[实际桌面](../../../../output/playwright/s2-04-live-desktop.png)、[实际窄屏](../../../../output/playwright/s2-04-live-mobile.png)、[合成签名成功桌面](../../../../output/playwright/s2-04-signing-1440.png)、[合成签名成功窄屏](../../../../output/playwright/s2-04-signing-390.png)、[合成 QR 窄屏](../../../../output/playwright/s2-04-signing-qr-390.png)。没有归档仍有效的真实 QR 会话图像。

## 5. 未解决与后续要求

1. **真实币安扩展与 App 签名尚未验收。** 当前是真实 SDK + 合成手机响应、模拟扩展、独立离线向量；用户之前确认的连接成功不替代签名验收。真实钱包可能不接受 1337 签名域链号；不自动切网、不修改协议域绕过限制。
2. **WalletCheck 与 L1 交易签名分开。** WalletCheck 通过不证明 Exchange / Agent 签名可用，更不证明下单成功。真实 L1 签名与 S2-05/08 的测试单、账户、资金条件、数量上限和清理方式一并确认后执行。
3. **S2-05 尚未开发。** 本包没有 Exchange 发送、取消/成交竞态处理或实际减仓。调用方仍须复核最新风险、账户、预览以及 nonce 预留；已有 S2-02 风险/费用未知限制不能被签名器绕开。S2-03 的 nonce 协调只限同源浏览器，跨设备限制继续存在。
4. **取消原生弹窗的能力有限。** 本站取消只废弃结果，需在钱包处理旧弹窗；底层未结束时继续阻止新签名。刷新会重新显式连接，不重用签名。
5. **QR 依赖第三方 relay 和 SDK。** 本轮看到一个备选域连接关闭，QR 仍可用；地区网络、手机后台和真实拒绝提示仍需实机验证。只放行锁定 SDK 的已核对域名。
6. **MetaMask/Rabby 实机、完整双语交易 UI、Builder 收费授权、主网交易和部署仍不属于本包完成项。** S1 正式 28/31 的缺口继续见[收尾清单](../../s1-07/CLOSEOUT.md)。未 commit、push 或部署。

交付文件、检查记录、父证据与截图 SHA256 见 [delivery.json](delivery.json)。
