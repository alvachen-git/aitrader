# S2-02 订单草稿与预览规则

核对日期：2026-11-30。实现范围是固定测试网的纯计算和本地预览；预览结果的 `submission` 始终为 `unavailable`，不会生成 Exchange action、nonce、cloid 或签名。

## 1. 输入与精度

首版只有单笔 GTC 限价草稿：买卖方向、限价、合约基础数量、reduce-only。输入使用十进制字符串，以 BigInt 定点计算名义额，不经 JavaScript 浮点数转换。

| 项目              | 规则                                                                        |
| ----------------- | --------------------------------------------------------------------------- |
| 价格、数量        | 必须为正；不接受科学计数、负号、逗号或空值                                  |
| 无损规范化        | 去首尾空白、前导零和小数尾零；不自动舍入或截断                              |
| perp 价格小数位   | 最多 `6 - szDecimals`                                                       |
| perp 价格有效数字 | 非整数最多 5 位；整数价格不受该 5 位限制                                    |
| 数量              | 小数位不超过 `szDecimals`；至少一个步长 `10^-szDecimals`                    |
| 普通委托名义额    | `限价 × 数量 >= 10 USD`                                                     |
| 本地长度限制      | 输入框最多 256 字符，去空白后数字最多 128 字符；乘积超过 128 字符不生成预览 |

价格/数量精度及整数例外依据[官方 Tick and lot size](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)；普通委托最小名义额与 reduce-only 不得增仓依据[官方错误响应](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/error-responses)。输入长度限制是本地实现限制，不是协议参数。GTC 与 reduce-only 语义参见[官方订单类型](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/order-types)。

BTC 示例（`szDecimals=5`）：`60000.000 × 0.00100` 无损规范化为 `60000 × 0.001 = 60`；`60000.1` 虽只有一位小数，仍因非整数超过五位有效数字而拒绝。`0.000001` 数量超精度；`60000 × 0.00001 = 0.6` 普通委托低于最小名义额。

## 2. 结果与未核实规则

验证返回 `errors / warnings / pending / preview`。有 error 时不生成预览；warnings 解释行情限制；pending 表示提交前仍缺依据。没有 error 不等于可交易：所有结果都含保证金、风险档位和交易所费用未核对项。

- 元数据过期、未来时间、退市、未知或冲突的市场模式、错环境/错市场版本阻止预览。普通委托遇到暂停开仓、空盘、单边盘、陈旧盘口也明确报错。
- 开仓许可未知时列为 pending；当前页面固定为未知，不从有报价或 metadata 推导可开仓。
- `noCross` 或 `onlyIsolated:true` 归为 `isolated_only`；`strictIsolated` 归为 `strict_isolated` 并保留专项待核对。矛盾或新枚举归为 unknown。原始模式缺失归为 `unspecified`，不声称已核实支持 cross。
- 有账户上下文时验证来源、Standard/Unified 分类、时效、保证金模式和元数据杠杆上限；unknown/Portfolio Margin 仍待验证。该上限不是完整风险档位验算。
- 当前页面没有测试网账户来源，所以账户、可用保证金、持仓和费用保持待核对。没有 Max、可用购买力、保证金需求或清算价估算；Builder 费显示 0，交易所费用不显示为 0。

reduce-only 单独处理：有可靠持仓时要求方向相反、非零仓位、数量不超过可减数量；超限直接报错，不静默裁剪。缺少持仓则 pending。空盘、单边盘或缺少新鲜行情只作警告，允许查看本地算术结果，避免把新开仓行情要求机械应用于减仓；这仍不会放行执行。

低于 10 USD 的小额 reduce-only 例外尚未得到足够官方依据，返回 `REDUCE_MIN_NOTIONAL_UNVERIFIED`；既不假设所有减仓豁免，也不将其冒充已核实可提交规则。此项及 strictIsolated 需要在对应执行路径开放前补齐。

## 3. 上下文与时效

草稿绑定 `testnet + walletId + account + dex + full coin + assetId + metadata revision`。账户地址规范化为小写；盘口、账户均必须来自同一个完整市场引用。抵押币、精度、模式、杠杆、持仓、来源时间、revision 和刷新代次也参与失效判断。

以下是本项目的预览时效策略，不是 Hyperliquid 的有效期保证：

| 数据                 | 最大年龄 |
| -------------------- | -------- |
| 元数据               | 5 分钟   |
| 盘口接收时间及源时间 | 各 30 秒 |
| 账户快照             | 15 秒    |
| 已生成预览           | 30 秒    |

预览到期取所有实际依赖的最早截止时间。仅减仓在缺少可用盘口时不把陈旧行情当作有效报价。未来时间、非法时间和已观察到的本机时间回拨均撤销旧结果。页面每秒更新时效，用户操作时再次检查。

## 4. 预览状态机

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> validating: 点击校验
  validating --> invalid: 存在错误
  validating --> preview: 生成规则预览
  preview --> draft: 修改输入
  invalid --> draft: 修改输入
  preview --> invalidated: 到期或上下文改变
  validating --> invalidated: 上下文改变或校验过期
  invalidated --> validating: 显式重新校验
```

状态、上下文和校验任务冻结；只接受当前内存任务及代次的结果。晚到、克隆、外来或已被编辑取代的任务不能恢复旧预览。账户或市场身份改变时清空输入；规则/资产 ID/数据变更撤销预览；刷新成功不会自动重新批准。页面重载清空草稿，不持久化。

这是预览状态机。待签名、提交中、订单未知/挂单/部分成交/取消等交易状态属于后续 S2-03～05，不以本状态机代替。

## 5. 实现与验证入口

- 计算与校验：`packages/execution-domain/src/decimal.ts`、`draft.ts`。
- 状态机：`packages/execution-domain/src/preview-machine.ts`。
- 页面：`apps/testnet-web/app/draft-editor.tsx`，固定端口 3150。
- 测试：`tests/unit/s2-draft.test.ts`、`s2-preview-machine.test.ts`、`tests/e2e-testnet/draft.spec.ts`；账户场景均为明确标注的 synthetic 数据。
- [S2-02 交付、验证步骤与未完成项](qa/s2/02/REPORT.md)。
