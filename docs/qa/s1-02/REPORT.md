# S1-02 实现与检查报告

日期：2026-11-29。范围：V0.3 S1-02（MarketRegistry、运行时 schema、公开 HTTP 取样）。本地实现，未提交、未部署；不代表完整 S1 已验收。

## 实现

- 九类公开响应解码：perpDexs、meta、metaAndAssetCtxs、spotMeta、l2Book、recentTrades、candleSnapshot、perpsAtOpenInterestCap、perpDexStatus。顶层损坏明确报错；元数据保留原始行及索引，坏行和价格缺字段局部降级；原始证据保留。
- MarketRegistry 动态发现 NVDA / TSLA / AMD，保存完整 mainnet/DEX/coin 身份；原始 DEX 与 universe 索引计算资产 ID，按 token index 解析抵押币。原生 DEX、同名市场及无法解析的候选有独立处理。
- 元数据规则包括精度、杠杆、显式/隐式保证金档位、模式原值与保守归一化、退市状态。缺少/矛盾字段有原因；不从净入金或空簿推导开市/停牌。
- revision 覆盖身份、规则及规则有效性；行情与接收时钟不参与。Store 更换 revision 后旧引用失效、依赖缓存清空。异常保证金表结构即使保留相同数值也会触发失效；描述字段不影响规则。
- PublicInfoReader 复用固定主网只读 transport，最多三次查询获得注册表；只使用同一次 metaAndAssetCtxs 的身份/上下文。没有自动轮询、重试、WS 或钱包调用。
- 离线命令 `inspect:markets`：先核验原始 hash、来源与 schema，再显示注册表；首页只更新工作包说明，尚不显示实时行情。

主要文件：[注册表](../../../packages/hyperliquid-adapter/src/markets/registry.ts)、[响应校验](../../../packages/hyperliquid-adapter/src/schemas/public.ts)、[公开 Reader](../../../packages/hyperliquid-adapter/src/public-reader.ts)、[领域类型](../../../packages/domain/src/markets.ts)、[接口契约](../../API_CONTRACTS.md)。

## 复现

从项目根目录执行，无需钱包或 API key：

```bash
./pnpmw inspect:markets
./pnpmw inspect:markets tests/fixtures/public/2026-11-29T11-24-06-729Z-f1aeca08
./pnpmw check
```

前两条完全离线，分别检查初次和本次归档样本。第三条运行格式、lint、类型、测试、样本完整性、源码能力边界、生产构建和两项浏览器测试；浏览器测试需已安装 Chromium，使用空闲的 3100 端口。初次浏览器安装见根目录 README。

开发页启动：`./pnpmw dev`，打开终端显示的本地地址（默认 127.0.0.1:3000）。页面没有实时数据；本轮主要通过离线命令和测试验收。

若需要新的公开样本，显式执行 `./pnpmw capture:public`，然后将其打印的新目录传给 `inspect:markets`。命令不覆盖历史样本，不应置于无限循环。发现缺失/无效/退市候选或不可用/降级上下文时，检查命令返回非零状态，并保留原因。

## 检查结果

| 检查                     | 结果             | 证据与范围                                                        |
| ------------------------ | ---------------- | ----------------------------------------------------------------- |
| 格式、ESLint、TypeScript | PASS             | 包、脚本、测试及 Web 类型检查通过，0 lint warnings                |
| 单元/契约测试            | PASS             | 6 个文件、120 项通过，包含此前 39 项保护性回归                    |
| 样本完整性及 schema      | PASS             | 两批共 30 份原始响应的来源、字节、SHA-256 及九类响应解码通过      |
| 源码只读边界             | PASS             | 11 个生产源码文件；没有新增网络出口、交易、签名或 WS 实例         |
| 两批离线注册表检查       | PASS             | 三候选均 found，ID/抵押币/规则正确，上下文 available              |
| 本轮公开 HTTP            | PASS（单次取样） | 15 次 /info 均 HTTP 200，原始字节和 manifest 已保存；没有账户查询 |
| 生产构建                 | PASS             | Next 16.4.6 生产构建通过，首页与 /_not-found 静态生成             |
| 浏览器回归               | PASS             | 2 项 Chromium 检查：桌面无外部请求/钱包调用，390×844 无横向溢出   |
| 云端 CI                  | NOT_RUN          | 尚未配置远程仓库；不把本机检查当作 GitHub Actions 结果            |

测试文件：[注册表/版本](../../../tests/unit/market-registry.test.ts)、[响应/Reader](../../../tests/unit/public-responses.test.ts)、[真实样本契约](../../../tests/contract/public-markets.test.ts)。异常数据来自明确标记的 [synthetic fixture](../../../tests/fixtures/synthetic/market-registry.json)，不属于真实主网证据。

构建检查的首次尝试在受限执行环境中报 PostCSS 子进程端口 EPERM；允许本地端口后仍复现。将可再生的 `apps/web/.next/cache/turbopack` 移到临时目录保留，再运行相同 `./pnpmw build && ./pnpmw test:e2e` 成功。没有改动构建器或应用来绕开检查。完整 check 的其他步骤与后续构建/浏览器步骤均已实际执行通过，并非声称首次串联执行一次成功。

最终于 2026-11-29 19:33（Asia/Shanghai）对修正后的代码重新执行完整 `./pnpmw check`，整条检查链退出码 0，包括 120 项单元/契约测试、构建和 2 项浏览器测试。

本轮截图：[桌面](../../../output/playwright/foundation-desktop.png)、[390 宽度](../../../output/playwright/foundation-mobile.png)。本地输出可再生，不加入 Git；测试结束后独立生产服务已关闭。关键源码和文档的本地交付快照见 [source-hashes.json](source-hashes.json)，不修改 S1-00/S1-01 的旧快照。

覆盖重点：null 占位、未选资产/坏行保留索引、改序失效、同名不同 DEX、原生资产 ID、候选缺失/无效/退市、重复 coin/DEX/token、非 USDC 抵押币、表缺失/重复/非法档位、模式未知/冲突、上下文长度不等、Mark/Oracle 缺失与非法数值、错误 market/interval、数字精度、空/单边/交叉盘口、取消和错误不重试。

非法数值回归还覆盖任意非数字文本、空串和小数点：Zod 的 refinement 不保证在 regex 报错后停止执行，因此比较前独立检查十进制语法，避免 Decimal 构造异常越过逐字段降级路径。

## 公开样本观察

本轮原始包：[2026-11-29T11-24-06-729Z-f1aeca08](../../../tests/fixtures/public/2026-11-29T11-24-06-729Z-f1aeca08/manifest.json)。它是单次公开 HTTP 观察，不是持续行情、盘口可成交性或交易时段验证。

| coin     | 原始 DEX 索引 | 原始 universe 索引 | 资产 ID | 最大杠杆 | 抵押币         | 模式                   |
| -------- | ------------- | ------------------ | ------- | -------- | -------------- | ---------------------- |
| xyz:NVDA | 1             | 2                  | 110002  | 10       | token 0 / USDC | unknown：原字段未给出  |
| xyz:TSLA | 1             | 1                  | 110001  | 20       | token 0 / USDC | unknown：原字段未给出  |
| xyz:AMD  | 1             | 14                 | 110014  | 10       | token 0 / USDC | isolated_only：noCross |

上述是样本值，代码未硬编码 ID、数组位置、抵押币或杠杆。两批规则 revision 相同：`sha256:7d4eb21fae0c85894ca9269d1538af938b9d86f134d8f07b4c96d07623924e47`；不同的行情值不改变规则版本。三个市场 protocolStatus 均为 unknown。

## 尚未解决与后续范围

- NVDA/TSLA 缺少显式 marginMode；当前正确显示 unknown，不据此推断全仓或任何交易许可。
- 没有可验证的停牌/交易时段/节假日/公司行动机器来源；协议状态继续 unknown，S2 前需解决相应交易约束。
- WS、快照协调、行情新旧判断、断线恢复、并发旧响应隔离尚未开发，属于 S1-03。单次 HTTP 和本轮 revision 测试不抵消这些验收。
- 真实账户模式、余额/仓位/委托、钱包扩展未验证；userAbstraction=default、额度数组方向和旧模式语义等仍见 S1 原报告，属于 S1-04/S1-07。
- 正式市场路由和行情/账户 UI 在 S1-05；本轮 resolver 的多 DEX 隔离不代表账户及整页端到端验收通过。

AC-03 已有完整 fixture 证据；AC-04 至 AC-07 只完成数据层部分，完整条目仍 NOT_RUN。见 [验收矩阵](../s1/acceptance-matrix.md)。下一工作包为 S1-03，不在本轮自动实施。

工作包结论：S1-02 PASS；当前没有阻断该工作包交付的问题。
