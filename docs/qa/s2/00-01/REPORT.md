# S2-00 / S2-01 交付报告

日期：2026-11-30（Asia/Shanghai）。范围：可执行协议契约、独立测试网公开读取与本地应用骨架。

S2-00 / S2-01 已实现。这里的“可执行契约”指 schema 可以运行和测试；没有签名、下单、撤单、减仓、收费或账户查询能力。S2 后续交易闭环尚未完成，S1 仍保留自身未验项。

## 运行与人工验证

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev:testnet
```

打开 [测试网核对页](http://127.0.0.1:3150)。主网仍用 `./pnpmw dev` 和 3000 端口。两者独立，不通过 URL 或环境变量切换网络。

1. 确认右上角 `Testnet · 只讀`，来源显示测试网域名；没有钱包或订单提交按钮。
2. 切换 BTC / xyz:NVDA / xyz:TSLA / xyz:AMD，查看资产 ID、抵押币与模式。ID 为本次读取结果，不能以本报告的历史值替代后续 metadata。
3. 点击“更新快照”，查看来源时间和接收时间。超过 30 秒显示“陈旧快照”；单边盘、空盘不补造另一侧价格。
4. AMD 显示逐仓限制；界面不会修改保证金模式。展开“市场核对信息”查看版本。
5. 切到 390 像素宽度，盘口上下排列，无整页横向溢出。断网后更新应显示无法核对，恢复网络后可重试。

生产模式：`./pnpmw build:testnet` 后 `./pnpmw start:testnet`。3150 若已在运行，不要重复启动；先使用现有页面，停止对应终端后再切开发模式。

## 已执行检查

| 检查                          | 结果与范围                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------ |
| 全量单元/契约                 | 406 PASS / 25 文件，其中 S2 新增 75 项                                         |
| 格式、Lint、两应用类型检查    | PASS；最终文档格式检查另见交付记录                                             |
| 两应用生产构建                | PASS                                                                           |
| 测试网浏览器                  | 5 PASS；公开样本回放 + 故障注入；桌面、390px、网络 CSP、迟到响应、立即陈旧标记 |
| 主网浏览器                    | 29 PASS / 10.7 分钟；含实际预算等待、20 轮切换与账户故障恢复                   |
| 源码边界                      | PASS / 52 生产 TS/TSX 文件；包依赖隔离、禁止执行原语、固定网络入口             |
| 历史样本/观察/账户/终端验证器 | PASS；历史失败与未完成记录仍保留，并未改判                                     |
| 新适配器公开 API              | PASS；4 次 metadata + 4 次盘口，共 8 次 Info；账户/钱包/Exchange 均为 0        |

两个当前构建 ID：主网 `qI1y9-0BxNzRmjCZst4RD`；测试网 `xy__f9hpfoM5va8XDllJ7`。本轮未重跑一小时长时测试；旧长时证据仍绑定其原构建。CI 工作流已纳入两套应用和测试网浏览器用例，但未推送、未执行远程 CI。新增三个工作区复用已锁定的第三方版本，离线冻结锁文件安装通过；上一版 S1 应用/包的 50 个文件哈希均保持一致。

最新公开 API 核对在北京时间 **18:43:58–18:44:02** 完成，见 [公开报告](public/2026-11-30T10-43-58.508Z/report.json)：BTC 20/20 档、NVDA 4/2 档、TSLA 4/0 档、AMD 0/1 档。XYZ 槽位为 65，候选 ID 为 TSLA 750001、NVDA 750002、AMD 750014。它们是单次公开观察，不能代表真实成交能力。

测试截图：`output/playwright/s2-testnet-desktop.png`、`output/playwright/s2-testnet-mobile.png`，使用历史公开样本回放。已检查版式。

实际连网页面也通过 Playwright 打开并切换四个市场，BTC 测试网 ID 为 3，NVDA 750002，AMD 750014；网络记录 8 次测试网 Info 均为 200，390px 无整页横向溢出，localStorage/sessionStorage 均为空。记录见 [页面摘要](live-browser-summary.json)、[网络记录](live-browser-network.txt)、[NVDA](live-browser-nvda.yml)、[TSLA](live-browser-tsla.yml)；截图为 `output/playwright/s2-live-nvda.png`、`output/playwright/s2-live-amd-mobile.png`。这一轮使用构建 `S9E5xS5Z4XKI6sFbj6Btw`，发现的 favicon 404 已补齐；最终构建重新通过 5 项浏览器回归。

最终构建实际页面复查：5 次 Info、页面脚本和图标均为 200，控制台 0 错误 / 0 警告；见 [最终网络记录](live-browser-final-network.txt) 和 [控制台](live-browser-final-console.txt)。当前 3150 运行此最终构建，3000 主网服务保持原有运行状态。交付文件及父证据哈希见 [delivery.json](delivery.json)。

## 本轮修正与未解决项

- 契约区别协议拒绝、逐项错误、未知结果；未知状态不会冒充成功。保留部分成交字段和包含 Builder 费的原始总费，不提前实现对账。
- 元数据重排、规则/抵押币变化使引用失效；缓存键在网络等待前绑定，避免外部突变造成串位。
- 元数据或盘口失败后可重试，切市场会清理旧快照，迟到响应不会覆盖新市场。
- 旧来源快照刚返回就标记陈旧；页面不声称实时流或交易已开放。
- S2-02 至 S2-08 尚待开发：市场级十进制/数量约束、订单预览与状态机、nonce/持久化恢复、钱包签名、三项执行操作、双语交易 UI、Builder 和真实账户验收。
- 真实测试钱包、测试币、许可市场/数量和 Builder 地址仍未指定，本轮不需要这些信息。
- 币安扩展与 App 只读连接反馈不等于签名验收；MetaMask/Rabby、Standard 细项以及 S1 常规/周末时段样本仍见 [S1 收尾](../../s1-07/CLOSEOUT.md)。

完整重现：`./pnpmw check`。浏览器主网回归包含真实预算等待，通常约 10 分钟。只验证 S2 页面：先 `./pnpmw build:testnet`，再 `./pnpmw test:e2e:testnet`。重新抓公开测试网数据：`./pnpmw probe:testnet`。

下一包是 **S2-02：订单草稿、市场规则校验、预览失效与状态机**。
