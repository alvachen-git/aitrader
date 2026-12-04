# S1-05 单页终端交付报告

日期：2026-11-30（Asia/Shanghai）。范围：V0.3 S1-05，沿用此前钱包连接功能。

**结论：S1-05 本轮工程范围完成。** 完整 S1 尚未验收；下方明确区分模拟浏览器、真实公开行情和未测钱包/账户。

## 交付范围

- `/` 根据发现结果进入可用候选；`/trade/[dex]/[symbol]` 由 Registry 解析。NVDA / TSLA / AMD 入口、搜索、无候选/缺失/退市提示，不把任意路由拼成协议 coin。
- 单页组合：独立 Last / Mark / Oracle、原始资金费、OI 单位与 USD 成交额、1m / 15m / 1h K 线、L2 两侧各十档及 decimal 累计量、中价/价差、最近成交和合约规则。图表缺桶不补造。
- 账户模式、Standard 分 DEX / Unified spot 余额、原生与 XYZ 的全部返回持仓/委托；保留缺值、来源时间、错误和非原子快照说明。市场不可用不隐藏已有账户风险。
- 英文/繁中，桌面与 390 像素窄屏；保留 Binance 扩展 / App QR、MetaMask、Rabby 只读连接。`/account` 继续作为繁中诊断工具。
- TerminalSession 统一页面生命周期和 290 weight/min 请求队列；最多公开、账户各一条 socket。市场/周期切换、隐藏/恢复、离页清理均通过会话层执行，组件不直接联网。
- 实际排队等待与 WS 同步超时分开，界面提示预算排队。等待期间不提高请求预算，不发起重复重连。

没有新增交易、签名、收费或资金动作。S1-06 的深度/资金费观察估算和 S1-07 的最终验收未提前标为完成。

## 复现与手工验证

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev
```

打开 `http://127.0.0.1:3000/`，端口以终端输出为准。无需 API key 或私钥。

1. 三只市场依次切换，直达 `/trade/xyz/TSLA`，确认标题/盘口/逐笔一致。搜索 `AMD` 可筛选入口。
2. 切换三种 K 线周期，缩放/拖动后点 Fit chart。检查 Last/Mark/Oracle 独立、缺值显示 —。
3. 切 EN / 繁中，将浏览器设为 1440×900、1280×800、390×844。窄屏向下滚动访问完整账户栏，宽表格内部滚动。
4. 点 Connect wallet，选择提供方，再显式只读连接；检查三个账户分栏、地址切换和断开。真实钱包验证由用户设备完成，开发者本轮未进行真实授权。
5. 用不存在的路由测试不可用页；频繁切换出现排队提示后等待自动继续。隐藏页面/恢复后检查重新同步，断网时确认不会把陈旧盘口当有效价格。

```bash
./pnpmw check
```

测试将启动独立 3100 端口生产服务，结束自动关闭。整页预算测试实际等待滚动窗口，预计数分钟。模拟 provider / HTTP / WS / 手机加密握手不是真实账户验收。

## 检查记录

本机 macOS arm64；Node 24.22.3 / pnpm 11.25.0。以下检查分别实际执行。

| 项目                                | 结果         | 说明                                                                                                  |
| ----------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------- |
| 冻结离线安装、peer 检查             | PASS         | 现有缓存/依赖上校验 lockfile；无 peer 问题，保留币安 Web Crypto 补丁。不是新机器重装声明              |
| 单元与契约                          | PASS         | 17 个文件、246 项；新增整页生命周期/注册表路由/旧发现丢弃/decimal 累计/45 秒排队不误重连              |
| ESLint、类型检查                    | PASS         | 已执行，无错误                                                                                        |
| 公开样本                            | PASS         | 30 份原始 JSON、schema、provenance、SHA-256                                                           |
| 历史观察与账户探针复核              | PASS         | 只复核已归档证据；早期 INCOMPLETE 保留，零地址不是实际账户验收                                        |
| 只读源码边界                        | PASS         | 38 个生产 TS/TSX 文件                                                                                 |
| 生产构建                            | PASS         | 首页、动态交易路由、账户诊断、币安 frame、icon 成功                                                   |
| Playwright Chromium                 | PASS         | 18 项通过，耗时约 2.7 分钟；三市场/周期、钱包保持、余额/委托、不可用页、双语三视口及既有币安 SDK 回归 |
| 格式检查                            | PASS         | 源码、配置和交付文档格式通过                                                                          |
| 真实公开行情页面                    | PASS（短时） | 三候选均观察到 Live；三周期返回 K 线，繁中 390 窄屏无溢出；不代表长时稳定性                           |
| 真实扩展/手机授权、Standard/Unified | NOT_RUN      | 未连接真实钱包，未调用签名/交易                                                                       |
| 云端 CI、发布/部署                  | NOT_RUN      | 本轮仅本地实现与检查                                                                                  |

首次整页自动化揭示共享预算等待可能超过旧 30 秒同步期限，已修复并增加回归。随后测试夹具跨分钟为同一桶重新生成不同 OHLC，触发乱序保护；已改成按绝对桶生成稳定行情，并遵守 HTTP 请求时间窗口。失败没有被跳过或通过提高预算掩盖。

## 页面证据

合成截图用于布局和边界验收，不是主网行情或账户证据：

- [1440 英文](../../../output/playwright/terminal-1440-en-synthetic.png)
- [1280 繁中](../../../output/playwright/terminal-1280-zh-TW-synthetic.png)
- [390 繁中](../../../output/playwright/terminal-390-zh-TW-synthetic.png)

真实公开页面记录与截图：

- [NVDA 记录](../../../output/playwright/terminal-live-nvda.txt)、[桌面截图](../../../output/playwright/terminal-live-nvda.png)
- [TSLA 首次记录](../../../output/playwright/terminal-live-tsla.txt)
- [AMD 记录](../../../output/playwright/terminal-live-amd.txt)、[繁中窄屏记录](../../../output/playwright/terminal-live-mobile.txt)、[窄屏截图](../../../output/playwright/terminal-live-mobile.png)

真实页面运行于 2026-11-30 04:51–05:01 UTC 附近。NVDA、AMD 进入 Live；AMD 15m 已同步，1h 返回 121 根 K 线。TSLA 初次记录为 Syncing，后续 [15 秒逐秒观察](../../../output/playwright/terminal-live-tsla-observation.txt) 明确显示：盘口陈旧时 Syncing、新盘口到达变为 Live、再次陈旧恢复 Syncing；没有应用警告，符合 5 秒盘口规则，未被隐藏。最后新开页面控制台无应用错误；首次发现的 favicon 404 已补 icon.svg 并重建。

主网实测没有连接任何钱包；公开网络和最终控制台记录见 [请求记录](../../../output/playwright/terminal-live-network.txt)、[控制台](../../../output/playwright/terminal-live-console.txt)。

这些文件和 Playwright HTML 报告是本地再生输出，不入版本控制。版本对应 [source-hashes.json](source-hashes.json)，是本地未提交快照；旧工作包哈希不改写。

## 未解决与后续范围

- **真实钱包与账户核对待验**：自动化替身不能代替扩展授权、手机确认、真实 Standard / Unified 已有持仓/委托对照。AC-14 / AC-30 保持 NOT_RUN。
- **S1-06 未开发**：方向/数量输入、盘口 VWAP/覆盖率、费率周期与条件费用估算。当前展示原始费率并明确周期未确认。
- **S1-07 未完成**：整页连续 60 分钟、交易时段/盘外/周末窗口、真实账户故障恢复及最终验收。
- 外部定价日历、协议停牌机器可读来源、`default` 有效模式、额度方向数组仍未获得充分确认；保持 unknown 或原始值，不以行情可读推导可交易。
- 频繁切市场/周期会共享预算排队，通常约一分钟；HTTP 错误/重试可延长等待。已有明确提示和恢复，不把这种等待当即时刷新承诺。
- 与规格“默认一条 WS”有记录的实现差异：一个页面所有者管理公开/账户两条能力分离的 socket，最大 6 + 6 订阅，避免无版本号来源串代。见 D11；长时资源验收仍在 S1-07。

下一工作包为 S1-06。完整 S1 尚未验收，当前也不是可提交交易的产品。
