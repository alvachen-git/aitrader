# S1-07 时段证据登记

官方依据核对日：2026-11-30。通过 agent-reach / Exa 查找，并打开 Nasdaq 官方页面确认。

- [Nasdaq Trading Schedule](https://www.nasdaq.com/market-activity/stock-market-holiday-schedule)：股票核心交易时段为工作日美东 09:30–16:00；2026 年 11 月 26 日休市、27 日提前收市，30 日未列为休市日。
- [NYSE Holidays & Trading Hours](https://www.nyse.com/trade/hours-calendars)：作为独立官方日历交叉核对。

本次分类只描述**美股现金市场参考窗口**，不据此推导 XYZ 协议是否开放交易、Oracle 使用哪一数据源或合约停牌状态。产品中的外部定价时段仍保留未确认；没有添加自动开盘/停牌逻辑。

| 要求                  | 当前状态 | 证据                                                                                                                   |
| --------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| 盘外 ≥30 分钟         | PASS     | 2026-11-30 06:42:43–07:42:45 UTC，实际 60 分 2.6 秒；美东 01:42:43–02:42:45，人工核对见 [窗口记录](window-review.json) |
| 核心交易时段 ≥30 分钟 | NOT_RUN  | 本轮当前时间不在该窗口；需按官方日历另行实际采集                                                                       |
| 周末 ≥30 分钟         | NOT_RUN  | 本轮为美东周一；此前分钟级样本不能抵作 30 分钟周末样本                                                                 |

采样命令（先启动独立生产预览，如 3102）：

```bash
./pnpmw observe:terminal --seconds 1800 --window regular --basis '实际日期、America/New_York 时间范围及官方日历链接'
./pnpmw observe:terminal --seconds 1800 --window weekend --basis '实际日期、America/New_York 时间范围及官方日历链接'
./pnpmw verify:terminal
```

`--window` 是操作者声明，manifest 的 `window.verified` 默认 false；离线脚本不把这个参数当成官方日历验证。必须结合样本起止 UTC 转换为 America/New_York 后人工核对，才能在此表登记窗口通过。跨时段的一段样本不自动算每个窗口各 30 分钟。

原规格 XYZ specifications-and-schedules 链接在本轮读取失败，保留这个未确认项。Nasdaq 日历仅用作现金市场参考，不替代部署者机制。

下一次可用窗口、北京时间/美东/UTC 换算及 35 分钟采样命令见 [S1 收尾清单](CLOSEOUT.md)。这些是计划，未创建自动采样任务，实际采样前后仍需核对时间和日历。
