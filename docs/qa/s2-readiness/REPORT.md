# S1 收尾与 S2 准备报告

日期：2026-11-30（Asia/Shanghai）。本轮交付文档、人工回报和公开测试网取样；没有改动生产代码、依赖或钱包权限，没有发送交易。

## 已完成

1. [S1 收尾清单](../s1-07/CLOSEOUT.md)：分清已确认的币安连接与同步、尚缺的 Standard 信息、MetaMask/Rabby 测试条件和未来采样窗口。
2. [S2 开发计划](../../../StockPerp_S2_Testnet_Development_Plan.md)：9 个工作包、15 项验收标准、独立测试网结构、订单恢复与三个基础操作的交付顺序。
3. 用户最新回报已记录：币安 App 手机扫码连接测试成功；MetaMask/Rabby 无可用账户，无法测试。仅连接项为 USER_REPORTED_PASS，不把其他真实钱包流程或签名记成通过，见 [人工证据](user-wallet-followup.json)。
4. V0.3 页头同步当前进度，澄清 Builder 收费地址资格的主体；S1 原始验收条件未变。

## 公开测试网取样

仅调用 `https://api.hyperliquid-testnet.xyz/info`，共 8 次请求。账户查询、Exchange 请求和钱包调用均为 0。域名依据 [官方 API 文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)；未使用正式应用的主网读取器去切换网络。

| 证据批次（UTC）                                                      | 请求                                      | 结果                                                           |
| -------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------- |
| [10:04:37 起](testnet-public/2026-11-30T10-04-37.045Z/manifest.json) | perpDexs、原生 meta、xyz meta、BTC l2Book | 4 个 HTTP 200；发现测试网 XYZ 和三个候选，BTC 盘口双边各 20 档 |
| [10:05:56 起](testnet-public/2026-11-30T10-05-56.469Z/manifest.json) | spotMeta、NVDA/TSLA/AMD l2Book            | 4 个 HTTP 200；抵押品索引 0 对应 USDC，股票盘口见下表          |

单次观察：

| 市场        | 买档 / 卖档 | 元数据情况                                | S2 用途                                  |
| ----------- | ----------- | ----------------------------------------- | ---------------------------------------- |
| BTC（原生） | 20 / 20     | 测试网原生 meta 可发现                    | 基础执行联调候选，不能替代股票验证       |
| xyz:NVDA    | 4 / 2       | 存在；未标退市                            | XYZ 联调候选，执行前重核状态和数据新鲜度 |
| xyz:TSLA    | 4 / 0       | 存在；未标退市                            | 单边盘口场景，不能据此保证成交           |
| xyz:AMD     | 0 / 1       | `onlyIsolated:true`、`marginMode:noCross` | 单边盘口及保证金限制覆盖；不自动切逐仓   |

XYZ 的 DEX 槽位在本批响应中为 65，三个候选的 universe 索引分别为 TSLA=1、NVDA=2、AMD=14。只作快照记录，不写成运行时常量。以后每次从对应网络重新解析，不能复用主网映射。

原始响应文件逐字节保存，manifest 记录请求、接收时间、状态码、大小和 SHA-256。没有把 metadata 存在或盘口非空标为“可交易”，也没有核对某个测试者的余额、可用保证金或水龙头资格。

复核公开形态可用如下只读请求；新响应可能变化，不覆盖既有快照：

```bash
curl --fail --max-time 15 https://api.hyperliquid-testnet.xyz/info \
  -H 'Content-Type: application/json' \
  --data '{"type":"perpDexs"}'
curl --fail --max-time 15 https://api.hyperliquid-testnet.xyz/info \
  -H 'Content-Type: application/json' \
  --data '{"type":"meta","dex":"xyz"}'
curl --fail --max-time 15 https://api.hyperliquid-testnet.xyz/info \
  -H 'Content-Type: application/json' \
  --data '{"type":"l2Book","coin":"xyz:NVDA"}'
```

## 契约核查结果

- 下单/撤单响应不能仅判断 HTTP 状态；未知状态的恢复需要保留意图并查询，对应 S2-03/05。
- 签名网络、transport 网络和市场身份必须一起锁定；已安装 SDK 的默认主网参数不能直接沿用，对应 S2-01/04。
- Builder 资格的主体和费用单位在计划中澄清；无测试 Builder 时不宣称完成收费验收，对应 S2-07。
- 官方水龙头存在资格条件；本轮未验证或领取，不要求用户为此新增主网存款。

以上协议依据与本地 SDK 检查路径逐项列在 [开发计划第 3 节](../../../StockPerp_S2_Testnet_Development_Plan.md#3-协议核对与实现决定)。首次尝试的旧水龙头文档路径无法访问，后续找到并读取 [当前官方页面](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet)，未用猜测补全规则。

## 检查与未完成事项

本轮检查范围为文档格式、JSON/样本完整性、来源和链接、生产代码未变及只读边界。没有因为文档变化重复跑 10 分钟浏览器测试，也没有把既有 331 项单元/契约、29 项浏览器结果冒充本轮新执行。最终检查结果及文件哈希见 [交付记录](delivery.json)。

- S1 仍为 28 PASS / 3 NOT_RUN；Standard 细节、MetaMask/Rabby 覆盖及两个时段窗口未完成。没有创建定时任务或后台等待进程。
- 核心窗口候选为北京时间 11 月 30 日 22:35 起；周末候选为 12 月 5 日 13:05 起，均计划采样 35 分钟。换算和人工复核方法见收尾清单，计划不计验收通过。
- S2-00 仅完成文档核查与公开样本，契约代码/fixture 测试仍待实现；S2-01 至 S2-08 尚未开发。
- 币安测试网签名、真实测试网账户、订单执行、收费及主网交易均未验收。下一包从 S2-00/01 开始。
