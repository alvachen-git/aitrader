# S1-03 实现与检查报告

日期：2026-11-29。范围：V0.3 S1-03（行情 WS、快照协调、时钟、退避与订阅隔离），包含演示 A。本地实现，未提交、未部署；不代表完整 S1 已验收。

## 本轮交付

公开行情会话已实现 DISCONNECTED / CONNECTING / SYNCING / LIVE / RECONNECTING。初始化先建立 HTTP 注册表和上下文基线，再接入 WS，协调盘口、近期成交和 K 线快照。三个候选各订阅 activeAssetCtx，当前市场另订阅 l2Book、trades、candle，通常共六个。正式交易页尚未实现；演示 A 使用命令行诊断工具。

- 盘口整本替换，按服务器时间拒绝旧快照；逐笔用稳定键去重，Last 独立于 Mark/Oracle。无成交只使 Last 变旧，不单独导致断流。
- 各源独立时钟。盘口超过 5 秒、空簿或单边簿时不输出可用中价/价差及估算资格；上下文 15 秒未更新触发重新交接。Oracle 无源时间戳时保持 null，不能据其接收时间判断标的市场开市。
- K 线按时间桶去重，使用成交次数/数量等累计字段判断完整程度，不把桶结束时间当更新版本。矛盾更新隔离并重新取样；没有成交的桶不补造。
- 连接和 HTTP 请求绑定代次。切市场/周期退订并关闭旧连接、移除监听器；取消请求并拒绝晚到响应，覆盖 A→B→A。隐藏页面暂停，回到前台重建基线；正式页面的可见性接线在 S1-05。
- ping/pong、握手和同步超时、带随机扰动的指数退避、恢复后的元数据/盘口/近期成交/K 线补读、规则 revision 失效处理已实现。元数据缓存五分钟。
- 单页共享 HTTP 调度器合并在途请求、独立处理消费者取消、顺序执行，滚动一分钟预算 290；对 429/503/超时/网络错误有限重试，保守预留返回条数产生的权重。每页连接尝试上限 20 次/分钟。
- 原生 WS 固定主网地址，只允许四类公开行情订阅及 ping。没有钱包、账户请求、签名、交易或资金动作；依赖与锁文件未增加。

主要代码：[会话](../../../packages/hyperliquid-adapter/src/quotes/session.ts)、[数据合并与时钟](../../../packages/hyperliquid-adapter/src/quotes/state.ts)、[WS 协议](../../../packages/hyperliquid-adapter/src/quotes/protocol.ts)、[网络出口](../../../packages/hyperliquid-adapter/src/quotes/socket.ts)、[请求调度器](../../../packages/hyperliquid-adapter/src/quotes/scheduler.ts)、[诊断工具](../../../scripts/observe-markets.ts)。详细契约见 [API_CONTRACTS](../../API_CONTRACTS.md)。

## 如何验证

从项目目录执行，无需钱包或 API key，使用项目入口解决本机 pnpm 路径问题：

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw observe:markets --seconds 150 --exercise
```

该命令联网读取主网公开行情，自动按以下顺序演练：NVDA / 1m → 第 20 秒 TSLA / 15m → 第 40 秒 AMD / 1h → 第 60 秒关闭本地连接并暂停 30 秒 → 重同步 → 第 120 秒 NVDA / 1m → 第 150 秒停止。终端每五秒显示摘要；完整市场身份、规则、时钟、盘口、K 线和原始脱敏消息保存在打印出的新目录。

验收时检查三个市场都曾进入 LIVE、稳定订阅数为 6、暂停期间订阅数为 0、恢复经过 SYNCING、最终 manifest 为 PASS。价格缺失为 null；stale 时计算资格必须关闭。LIVE 是会话同步状态，仍应逐字段看新鲜度，不能把它当作市场交易许可。网络异常时可能得到 INCOMPLETE，此结果不能当作通过；Ctrl+C 同样保留未完成记录。

仅看默认 NVDA 可用 `./pnpmw observe:markets --seconds 60`，最长支持 3600 秒。输出目录不覆盖旧记录。不要同时启动多个观察工具来验证单会话预算。

离线核验与完整检查：

```bash
./pnpmw verify:observations
./pnpmw check
```

`verify:observations` 校验日志字节/hash、时间、固定出口、HTTP/WS 解码、出站只读订阅、订阅清理、暂停与恢复证据，以及不可用盘口的计算门禁。初次调试的 INCOMPLETE 记录仍显示 INCOMPLETE；当前解码成功不追溯改变其历史结论。完整 check 还包含既有 HTTP fixture、格式/lint/类型、单元测试、源码边界、生产构建和两项浏览器回归。

首页启动仍用 `./pnpmw dev`，访问终端显示的本地地址。首页是开发状态页，实时行情从上述命令查看。浏览器测试需要匹配的 Chromium 和空闲的 3100 端口，初次安装见 [README](../../../README.md)。

## 检查结果

环境沿用已锁定版本：Node 24.22.3、pnpm 11.25.0、Next 16.4.6、React 19.3.1、TypeScript 6.0.3、Vitest 5.1.2、Playwright 1.65.1。

| 检查                                    | 结果         | 范围                                                                     |
| --------------------------------------- | ------------ | ------------------------------------------------------------------------ |
| 单元/契约测试                           | PASS         | 11 个文件、174 项；此前 120 项及新增 54 项                               |
| 格式、lint、类型、构建、浏览器          | PASS         | 完整 check 退出码 0；Next 生产构建与 2 项 Chromium 回归通过              |
| HTTP fixture                            | PASS         | 保留两批 30 份原始响应；不重写旧证据                                     |
| WS 观察完整性                           | PASS         | 三份日志全部 hash/解码通过；两份 PASS、一份 INCOMPLETE，后者不算成功演示 |
| 源码只读边界                            | PASS         | 17 个生产文件，只有指定 HTTP/WS 出口；账户流未开启                       |
| 真实公开行情演练                        | PASS（短时） | 两次 150 秒，三市场、三周期、本地断线 30 秒后恢复                        |
| 最终实测的源码一致性                    | PASS         | manifest 内 12 个采集器/核心源码 SHA-256 与交付时文件一致                |
| 云端 CI / 60 分钟 / 三时段 / 钱包与账户 | NOT_RUN      | 没有远程 CI 结果；完整 S1 验收待后续包                                   |

完整 `./pnpmw check` 于 2026-11-29 20:17（Asia/Shanghai）通过，退出码 0。首次尝试只在生成的观察 manifest 格式检查处停止；随后将整个观察证据目录与既有 HTTP fixture 一样排除自动格式化，由专用完整性检查验证，保留原始日志及 manifest 字节，再运行整条检查链通过。没有修改业务代码绕开检查。

浏览器回归仅验证开发状态页：无外部请求/钱包调用、390×844 无横向溢出；[桌面截图](../../../output/playwright/foundation-desktop.png)、[窄屏截图](../../../output/playwright/foundation-mobile.png)为可再生本地产物。测试结束后独立生产服务自动关闭。

测试重点包括 HTTP 比 WS 晚到、20 次市场/周期切换及 A→B→A、忽略取消的旧请求、完整盘口替换、重复/乱序成交与 K 线、冲突桶重新补读、空/单边/stale 盘口、无成交仍 LIVE、ack 不等于已同步、握手与 pong 超时、指数退避及稳定后重置、元数据变化与缺失 DEX、隐藏/恢复、请求合并与取消、滚动预算、错误有限重试、非法 JSON/二进制/超大帧，以及 dispose 后不泄漏计时器或已持有连接。故障测试使用明确的内存替身，不能替代真实故障时段观察。

测试文件：[行情状态](../../../tests/unit/quote-state.test.ts)、[会话故障](../../../tests/unit/quote-session.test.ts)、[调度器](../../../tests/unit/quote-scheduler.test.ts)、[WS 协议](../../../tests/unit/quote-protocol.test.ts)、[真实日志契约](../../../tests/contract/ws-observations.test.ts)。

## 真实观察记录

所有时间为 UTC，主网公开读，无账户地址输入。日志中公开逐笔的 users 地址数组已移除，JSON 重新序列化；manifest 的 SHA-256 对应保存后的字节，不宣称原始网络字节。

| 观察                                                                                   | 结果       | WS 入站 | HTTP | 最大订阅数 | 观察到的最高一分钟实际权重 |
| -------------------------------------------------------------------------------------- | ---------- | ------- | ---- | ---------- | -------------------------- |
| [11:52 调试，20 秒](observations/2026-11-29T11-52-25-027Z-98a02548/manifest.json)      | INCOMPLETE | 70      | 7    | 6          | 108                        |
| [11:56 演练，150 秒](observations/2026-11-29T11-56-53-597Z-9ff89118/manifest.json)     | PASS       | 450     | 28   | 6          | 204                        |
| [12:07 最终代码，150 秒](observations/2026-11-29T12-07-38-950Z-37ef5961/manifest.json) | PASS       | 448     | 28   | 6          | 204                        |

最终观察区间为 12:07:38.957–12:10:09.040 UTC。主动暂停从 12:08:38.999 开始，第 30 秒恢复连接尝试，约两秒后重新 LIVE。五次连接创建与五次关闭配对，没有重叠的已持有连接；最大 invalidFrames 为 0。总请求权重 362，HTTP 重试 0 次。最高一分钟实际权重由响应记录复算；运行时还为在途响应预留额度，两者含义不同。

真实接口差异已修复：l2Book 订阅确认带默认 nSigFigs:null、mantissa:null、fast:false，归一化仅接受这些默认值；candle 实测为单对象，解析器兼容文档数组形态。首次调试因确认差异未能同步，原日志保留，不覆盖为成功结果。依据：[官方订阅文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)、[心跳文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/timeouts-and-heartbeats)、[请求限制](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)。

首个成功观察中，TSLA 最近成交年龄超过 153 秒时会话仍有 LIVE 记录，符合“无成交不等于断流”。两轮演练也多次出现盘口超过 5 秒转为 stale/SYNCING，通过新 WS 或限频 HTTP 快照恢复。这证明降级与补读发生过，不证明盘口连续新鲜或会话连续 LIVE；快照计算门禁每次读取时独立核对年龄，连接状态由事件或一秒检查更新。

最后一轮 manifest 记录采样启动时的核心源码哈希；本地完整交付快照见 [source-hashes.json](source-hashes.json)。旧 S1-00/S1-02 报告和哈希保持历史状态。

## 未解决的问题与后续范围

- 尚未完成连续 60 分钟、交易时段/盘外/周末各 30 分钟观察，无法宣称长期无内存或订阅泄漏；保留 AC-28/AC-29 为 NOT_RUN，属于 S1-07。
- 本轮只演练本地断连，未制造服务商宕机或真实 HTTP 429；这些通过替身验证，生产故障表现仍待持续观察。
- recentTrades 只补有限近期窗口，不能保证补全断线期间所有逐笔。K 线最多请求约 5000 桶、保留 500 根；窗口不足、无成交桶与未知缺口明确记录。没有凭空补造历史连续性。
- activeAssetCtx 缺少服务器事件时间，必须通过 HTTP→新连接 WS 的单向交接避免乱序；无法证明该 Oracle 相对外部市场的实际更新时间。K 线累计值冲突会隔离和重同步，仍不能确认则保持未同步。
- 5 秒盘口阈值较严格，当前观察多次触发 stale；保持 V0.3 阈值并关闭估算，后续需结合更长窗口评估展示体验。切换市场/周期重建连接也有开销，达到每分钟连接上限会等待额度。
- 预算仅约束当前页面/会话注入的共享调度器；不能协调其他浏览器标签、工具或共享 IP。正式页面在 S1-05 必须复用同一调度器。
- 钱包、账户模式、余额/仓位/委托和账户 WS 属于 S1-04；正式图表/盘口/双语/可见性接线属于 S1-05；完整 VWAP 和资金费估算属于 S1-06。
- 上一包的未知项保留：NVDA/TSLA 保证金模式缺少明确字段，三个市场 protocolStatus 仍 unknown；停牌、节假日和公司行动的可靠机器来源待解决。本轮没有据净入金或价格更新推断交易许可。

AC-08/AC-09/AC-10 在本轮数据层和诊断范围通过；包含账户、正式组件或完整估算的条目只记录已完成部分，保持 NOT_RUN。详见 [验收矩阵](../s1/acceptance-matrix.md)。工作包结论：S1-03 PASS，当前没有阻断本工作包交付的问题；不自动开始 S1-04。
