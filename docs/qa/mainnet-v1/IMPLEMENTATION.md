# 主网人工交易第一版

日期：2026-12-02。范围是本地代码、默认预览构建和模拟验收；真实主网签名及资金操作未执行。

## 交付范围

- 3160 主网终端与 3150 测试网终端共用 UI、订单管理、资金预留、撤单优先、批量逐笔回执、成交/历史与恢复。原 3000 主网只读终端保留。
- `packages/execution-profile` 在构建时选择环境。普通包入口为测试网，主网使用 Webpack 精确别名；主网脚本显式使用 `--webpack`。页面另校验预期网络，构建配置错误会失败，不允许默默回退。
- 主网固定使用主网信息/交易/WebSocket 地址、Mainnet 授权与 L1 source `a`；测试网保持 Testnet/source `b`。引用、订单、快照、缓存、额度、nonce、IndexedDB 和钱包二维码通道按网络隔离。资产 ID 来自对应网络的 metadata，不复用测试网编号。
- 默认 `mainnet-release.ts` 为 `preview`：可以查看行情、连接账户和预览订单；钱包签名、会话启用、HTTP/WS 交易发送均阻止。URL、localStorage 或页面开关不能启用执行。
- `controlled` 构建仅允许明确列入的账户、新开仓品种。新开仓每单 10–100 USD；同一市场批量 2–5 笔、总名义金额至多 100 USD；买卖不互相抵扣。发送前和签名数据边界重复检查限额。
- 撤单不受开仓金额或开仓品种名单限制，仍通过受控账户门槛；主网 reduce-only 不套用 100 USD 开仓上限。小于 10 USD 的残余仓位暂在官方页面处理。
- 会话密钥仅在页面内存保留 30 分钟，刷新/断开/到期即失效；待发送项不自动恢复发送，已发送但结果未知的订单保留风险预留并查询恢复。授权结果未知也不自动重签。
- 无 Builder 授权、无 Builder 费用字段；交易所手续费正常计算与核对。
- 页脚提供诊断 JSON：仅版本、网络、能力模式与白名单计时的样本数/p50/p95/p99，不导出地址、持仓、订单内容、签名、密钥或原始请求。

## 本地启动

```bash
./pnpmw build:mainnet
./pnpmw start:mainnet
# http://127.0.0.1:3160/trade
```

测试网仍使用 `./pnpmw build:testnet` / `./pnpmw start:testnet`，端口 3150。不要覆盖或重启正在验收的构建。部署时主网与测试网也必须分开 origin；当前方案没有服务器后台或常驻私钥。

## 自动验证

```bash
./pnpmw lint
./pnpmw typecheck
./pnpmw test
./pnpmw test:mainnet
./pnpmw check:boundaries
./pnpmw build:mainnet
./pnpmw build:mainnet:synthetic
./pnpmw test:e2e:mainnet
```

`build:mainnet:synthetic` 只写 `.next-e2e`，只启用公开的 scalar-1 合成测试账户；浏览器测试拦截全部交易所 HTTP/WS 请求并验证签名。它不是可交给客户的构建，不得发布、用于存放资金或替代默认 `.next`。3161 为预览测试，3162 为模拟验收；普通 3160 永远读取 `.next`。

`./pnpmw check` 还回归 S1、测试网及历史证据校验。测试结论和真实验收边界见 [REPORT](REPORT.md) 与 [USER_ACCEPTANCE](USER_ACCEPTANCE.md)。

## 阶段与后续

| 阶段            | 当前状态                                            | 下一项                                                                |
| --------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| M0 测试网收尾   | 已有功能与本轮共享模块回归；先前用户反馈操作测试 OK | 保留股票真实成交/减仓、App 完整链路、长时运行等待验项，不抹掉历史缺口 |
| M1 主网预览     | 已实现：独立构建、网络隔离、主网 UI 与诊断导出      | 用户核对真实账户、余额来源、盘口与官方页面一致                        |
| M2 主网执行     | 已实现受控执行代码，使用合成账户验证                | 按具体账户和品种生成受控验收构建                                      |
| M3 小额真实验收 | NOT_RUN                                             | 用户确认小额验收参数并亲自签名；通过后再决定发布                      |

C1/C2 均移到后续清单，不是本版发布前置。IOC/市价、止盈止损、自动修改杠杆/保证金模式、转账/出入金、全历史资产曲线及收费功能不在本版范围。

## 协议依据

沿用锁定的 SDK action hash 与签名格式，参考 [签名说明](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing)、[nonce 与 API wallet](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)、[资产编号](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids) 和 [错误响应](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses)。合成签名回归证明本地格式与校验一致；最终交易所接受仍必须通过 M3。
