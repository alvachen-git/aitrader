# S2-04 链标识不一致修复

日期：2026-11-30。父交付：[S2-04](../04/REPORT.md)，父清单 SHA256 `743549f39d8a1b278a29a874b5cf436f1d034e7bb1cb807f3ad78cf0c234ba80`。**已修复普通检查消息的错误链标识；真实 Hyperliquid 订单直签路径仍未解决。**

## 问题与原因

用户 20:58 的真实币安扩展截图显示：钱包当前为 BNB Smart Chain，旧 WalletCheck 请求使用 domain.chainId=1337，钱包提示签名链不一致并禁用确认。本记录只保留必要诊断事实，不复制截图中的账户地址、钱包名称或原图。

这是本站检查消息设计错误，不是用户操作错误或已证实的 localhost 限制。EIP-712 明确建议钱包拒绝与当前活动链不匹配的签名域。[EIP-712 domainSeparator](https://eips.ethereum.org/EIPS/eip-712#definition-of-domainseparator)

Hyperliquid 真正的 L1 动作采用 Exchange / 1337 / Agent，不能为迁就钱包改成 56、1 或 Arbitrum 链号；普通自定义 WalletCheck 则不属于这个协议，可以且应当匹配当前钱包链。[固定提交的官方 Python 实现](https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/4e436273ab1bec32ca9cd78918f203daaf4fc0a5/hyperliquid/utils/signing.py)

旧模拟 provider 接受任意 domain.chainId，因此旧 31 项页面回归没有覆盖真实钱包的链校验。旧结果仍是其当时范围的模拟证据，不能作为真实币安支持证明。

## 修复内容

1. `WalletCheck.domain.chainId` 改为绑定的钱包当前链；严格限制为正的安全整数。BNB Smart Chain 使用 56。签名后按实际域恢复地址，不再固定用 1337 恢复普通消息。
2. 签名前后核对账户、钱包链、消息链和会话代次；切网、取消、旧结果失效规则继续生效。未知链或超出安全整数范围的链在请求钱包前拒绝。
3. 真正的 L1 仍固定 1337。当前浏览器直签路线在钱包链不等于 1337 时返回 `L1_WALLET_CHAIN_UNSUPPORTED`，在签名 RPC 之前停止。不会自动切网、添加虚构 RPC、改交易协议域、转用 personal_sign 或自动注册 agent。
4. 页面改为“錢包基礎簽名檢查”，连接后显示实际检查链号，并明确显示订单直签暂不可用；基础检查成功不会开放交易。
5. 模拟币安扩展现在严格要求 56；模拟 App QR 的已连接链为 1，要求消息链为 1。新增错误链、旧 1337 签名恢复、非法链、实际 L1 不变与签名前停止的回归。

这次修复没有修改 L1 字段排序、nonce、官方向量、S1 业务代码或能力边界。后续如选择 API agent 解决浏览器直签限制，需要先调整已批准计划的签名与密钥生命周期方案；本轮没有引入该能力。[官方 API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)

## 检查结果

| 检查                                | 结果                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| 单元 / 协议                         | 621 项、32 文件通过；新增 12 项                                                |
| 签名 / 钱包绑定 / 边界专项          | 85 项通过                                                                      |
| 测试网浏览器                        | 31 项通过，30.8 秒；严格检查链号的模拟扩展、真实币安 SDK + 合成手机响应        |
| 格式 / Lint / 双应用类型 / 源码边界 | 通过                                                                           |
| 测试网构建                          | 通过；Build ID `TK0uAXrNi3CJnrjFcrj_2`                                         |
| 最终 3150 页面                      | 更新标题和订单暂不可用提示，未连接时按钮禁用，390px 无溢出                     |
| 历史证据                            | S2-04 报告 / delivery / 11 张截图保持原始哈希；新图片使用 s2-04-chain-fix 前缀 |

[单元测试](unit-tests.txt)、[浏览器回归](browser-tests.txt)、[构建](build.txt)、[类型](typecheck.txt)、[Lint](lint.txt)、[边界](boundaries.txt)、[格式](format.txt)。

截图：[模拟 BNB 扩展桌面](../../../../output/playwright/s2-04-chain-fix-signing-1440.png)、[模拟 BNB 扩展窄屏](../../../../output/playwright/s2-04-chain-fix-signing-390.png)、[模拟 QR](../../../../output/playwright/s2-04-chain-fix-signing-qr-390.png)。本轮没有使用用户真实钱包签名，没有发出 Exchange 请求。未重跑 S1 浏览器整套，未 commit、push 或部署。

## 用户如何复验

1. 在币安扩展取消旧的 1337 签名请求。
2. 刷新 [钱包检查页](http://127.0.0.1:3150/wallet-check)，应看到“錢包基礎簽名檢查”，重新连接。
3. 当前仍是 BNB Smart Chain 时，页面应显示“檢查訊息鏈標識：56”。勾选说明，点击“基礎簽名檢查（不下單）”。钱包弹窗应为 StockPerp Wallet Check，链与当前钱包一致。

不需要切网、充值或添加网络。修复后的真实币安批准/拒绝结果仍待用户回报；若还有提示，记录提示文字即可，不提供完整签名。

## 未解决项

- **真实 L1 订单签名兼容机制未解决，S2-04 不能记作完整实机验收通过。** 本次用户截图针对旧自定义 WalletCheck，没有实际发起 Agent 订单签名；不能把它扩大为币安所有签名均不支持的结论。当前应用保守阻止跨链 L1 直签。
- 新普通消息的真实币安扩展和 App 签名还需复验；自动化签名来自公开测试密钥。
- S2-05 执行器尚未开发；交易测试必须在签名机制和具体测试范围确定后进行。不会用基础检查通过代替交易能力。

交付文件和父证据校验见 [delivery.json](delivery.json)。
