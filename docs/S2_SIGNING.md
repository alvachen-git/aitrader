# S2-04 测试网钱包签名适配

日期：2026-11-30。**后续更新：`/trade` 已采用钱包确认的 30 分钟 Testnet agent 会话接入交易，详见[交易设计](S2_TRADING.md)。下文保留 S2-04 直接签名路径的设计与限制；基础检查页不承担交易授权。**

最新更正见[链标识问题修复](qa/s2/04-chain-fix/REPORT.md)，原工程报告保留为[历史版本](qa/s2/04/REPORT.md)。用户实机截图确认旧版 1337 WalletCheck 在 BNB Smart Chain 下被币安拦截；现已改为当前钱包链的基础检查。Hyperliquid 订单直签兼容路径仍未解决，基础检查不能替代订单签名验收。

21:09 用户截图确认修复后的链标识 56 基础检查通过、恢复地址一致；结合连续反馈记录为币安扩展实机成功。App 扫码签名仍待验，真实 L1 直签仍未解决，详见[实机复验记录](qa/s2/04-chain-fix/USER_ACCEPTANCE.md)。

## S2-04 路径边界（交易扩展见 S2_TRADING）

- S1 `apps/web`、`packages/domain`、`packages/hyperliquid-adapter` 不增加签名能力。
- S2 独立 `wallet` 模块支持 EIP-6963、`window.binancew3w.ethereum`、传统注入 provider 及独立的 Binance App QR 桥接。
- 唯一签名 RPC 是 `eth_signTypedData_v4`，只接受严格限定的测试网 L1 或当前钱包链上的 WalletCheck 数据。不会回退到 personal_sign、旧版 typed data、其他钱包，不自动切网或添加网络。
- 基础检查页没有 Exchange 或下单入口。独立 `/trade` 已接入 S2-05 的执行前复核、journal、固定测试网发送与恢复；不自动重试交易。

## 官方协议对照

订单动作采用 L1 phantom-agent 签名。域固定 `name=Exchange`、`version=1`、`chainId=1337`、全零 verifyingContract；Agent 的 `source=b` 表示测试网。对于真实 L1，钱包当前 BSC / Ethereum 等链号不能替代协议签名域，也不能决定交易所网络。当前直签适配会在钱包链与 1337 不一致时返回 L1_WALLET_CHAIN_UNSUPPORTED，不打开签名弹窗；没有添加虚假 RPC 网络或生成 API agent 作为绕过方案。[官方 Signing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing)、[官方 Python 实现](https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py)

锁定社区 SDK `@nktkas/hyperliquid@0.33.3`，只在 `wallet/l1.ts` 导入 `createL1ActionHash`。不调用默认指向主网的 signL1Action，也不创建 ExchangeClient。动作由严格 schema 重新构造为官方 msgpack 字段顺序；nonce / expiresAfter 进入哈希，禁止 vault、Builder、额外字段和不规范数字字符串。缺省 cancel.f 被真正省略。

域与消息自行固定后交给钱包签署，`viem@2.58.8` 恢复签名地址，与所连接主账户比对。签名格式仅接受 65 字节、合法 r/s、low-s，以及 v=27/28（0/1 规范化）；不支持合约钱包或多签签名。[Viem 地址恢复](https://viem.sh/docs/utilities/recoverTypedDataAddress)

独立 Python 虚拟环境使用官方 `hyperliquid-python-sdk==0.23.0`、eth-account 0.13.7、eth-utils 5.3.1、msgpack 1.2.4 生成六组固定向量：BTC、XYZ、reduce-only、超过 32 位的 oid 撤单、f=true 撤单、cloid 撤单。同时保存主网消息摘要和无 expiresAfter 哈希作为反例。向量仅使用公开测试私钥标量 1 和 2023 年已过期动作，不是用户交易记录。

向量：[signing-vectors.json](../tests/fixtures/synthetic/execution/signing-vectors.json)；生成器：[generate-signing-vectors.py](../scripts/generate-signing-vectors.py)。生成器不访问网络。安装版本、官方 signing.py 文件 SHA256 和所有预期值在 fixture 内，测试无需 Python 环境或联网。Python 源码 SHA256：`938ec0a1f9611874b423ca946696e19a71d32d14709f521ea5d526f4398c0b85`。该固定包版本与所读 GitHub master 分别记录，未将 master 当作固定 fixture 来源。

## 生命周期和持久化边界

`reviewPreparedIntent` 从 S2-03 prepared 意图继承 clientIntentId、cloid、nonce、账户和市场。已标记发送的意图不能直接重签。撤单 review 支持 oid / cloid，nonce 的实际预留和撤单状态由 S2-05 接入；签名器本身不分配 nonce。

review 绑定 network、walletId、account、DEX、完整 coin、assetId、metadata revision、预览 contextRevision、动作、nonce 和有效期。签名时捕获不可变副本，调用方必须提供当前 review 获取函数；这不是风险校验豁免。签名前后均读取 eth_accounts / eth_chainId，并与实际待签名域核对；事件代次、调用方上下文、时间窗口、恢复地址均必须一致。contextRevision 必须随所有影响可执行性的上下文变化而改变。

- 每次签名最长 2 分钟；nonce 与本机时钟相差超过 60 秒拒绝。用户等待超时或本地取消后不自动重签。
- 同一个 provider 的底层请求未结束前，不允许叠加新签名。取消本站等待无法强制关闭扩展弹窗，晚到结果仍作废；需要用户在钱包处理旧请求。
- 钱包切账户/切链/切 provider、页面退出、显式取消或新签名代次均使旧结果失效；切回原地址不会恢复它。
- L1 返回一个只有 `consume()` 的内存句柄。消费时再次检查上下文、有效期与代次，只能使用一次。此包不发送它；S2-05 不能把消费成功等同于最新风险检查成功。
- 不把签名、检查消息或 QR session key 写入 journal、localStorage、sessionStorage、日志或 UI。现有恢复 journal 仍只保存最小意图，拒绝/取消签名不会伪装成交易所拒单；S2-05 负责处理 prepared 意图的后续选择。

## 币安 App QR

采用同一锁定版本 `@binance/w3w-ethereum-provider@1.1.13` 及既有密码随机数补丁。与 S1 分开实现，channel 为 `stockperp-binance-testnet-sign-v1`；父页和 iframe 双向检查 origin、窗口 source 和 channel，桥接两端都校验 RPC 和完整 typed data。

SDK 只在用户选择扫码后加载到 `/wallet/binance`。该同源 iframe 用于生命周期拆卸与内存 Storage 替代，不是隔离同源恶意代码的安全沙箱。父页面仍正常保存其他业务数据；SDK 的日志只在此 frame 内关闭，避免输出原始 RPC、地址、会话密钥或签名。退出移除 frame、relay sockets、定时器和 session；SDK session 不在刷新后复用。

CSP 只为这个 frame 放行锁定 SDK 中明确列出的四个 relay 路径：`nbstream.binance.com`、`nbstream.binance.click`、`nbstream.binance.info`、`nbstream.yshyqxx.com` 的 WSS `/wallet-connector`。主页面不放行 relay；frame 不放行 Hyperliquid。默认页和 frame 均不放行 Exchange。SDK 将来更换域名时需重新核对，不能放开任意 connect-src。

## 用户可配合的最小检查

打开 [钱包检查页](http://127.0.0.1:3150/wallet-check)，选择币安扩展或 App 扫码，连接并勾选说明，再点击“基礎簽名檢查（不下單）”。弹窗应为 `StockPerp Wallet Check`，包含地址、本站 origin、随机 challenge、2 分钟有效期，以及“不下单或授权资产”的英文说明。用户可批准或拒绝；无需测试币。

这是 WalletCheck 自定义消息，域和类型与真实 Exchange / Agent 签名不同，不能用作 Hyperliquid 下单。消息的 domain.chainId 来自连接时的钱包当前链号，并在签名前后再次核对。BNB Smart Chain 为 56；该消息仅核对普通 EIP-712 v4 和恢复地址，**即使通过也不能宣称订单签名或交易成功**。真实 L1 签名兼容路线必须先解决，再与 S2-05/08 的具体交易测试单另行确认。EIP-712 标准允许钱包拒绝当前链号不一致的消息，因此不能从基础检查成功推出订单签名可用。[EIP-712](https://eips.ethereum.org/EIPS/eip-712#definition-of-domainseparator)

不要求用户操作恢复演练、阅读 nonce 或测试代码。开发者测试入口见报告。
