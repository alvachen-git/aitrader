# S1-00 / S1-01 交付报告

日期：2026-11-29（Asia/Shanghai）。

**结论：S1-00 与 S1-01 的本轮范围完成。** 可启动最小工程，契约与真实公开样本已归档，只读出站保护及基础检查通过。V0.3 整个 S1 尚未验收。

## 1. 交付

- pnpm workspace：Next.js Web、domain、hyperliquid-adapter。
- Node 24.22.3 / pnpm 11.25.0，以及固定版本依赖、lockfile、CI 配置、环境模板。
- [API 契约](../../API_CONTRACTS.md)：15 类 Info 请求、8 类 WS 订阅、账户模式、字段缺失/未知语义、来源及验证深度。
- [工程决策](../../DECISIONS.md)：SDK 限制、依赖兼容性、只读边界及后续范围。
- 15 份真实主网公开响应，完整 request/时间/来源/SHA-256；没有采集真实账户数据。
- 严格 HTTP 入口、WS 出站消息编码及 provider 方法限制；没有 ExchangeClient、signer 或交易能力。
- 一个开发状态页；没有行情展示、钱包连接或伪造市场数字。

## 2. 实际检查结果

本机：macOS arm64，Node v24.22.3，pnpm 11.25.0。以下为分别实际执行的检查；README 的 pnpm check 将同一组检查串联。

| 检查                  | 结果               | 证据或说明                                                                                             |
| --------------------- | ------------------ | ------------------------------------------------------------------------------------------------------ |
| 依赖安装与 lockfile   | PASS               | pnpm install 成功                                                                                      |
| 干净工作区冻结安装    | PASS               | 新临时目录仅复制 manifests/lockfile，pnpm install --offline --frozen-lockfile 成功，226 个包从缓存重建 |
| pnpm peers check      | PASS               | No peer dependency issues found                                                                        |
| pnpm format:check     | PASS               | 源码、配置和文档格式通过；原始样本与规格书有意排除格式重写                                             |
| pnpm lint             | PASS               | ESLint 10 + TS/Next 官方规则，0 warnings                                                               |
| pnpm typecheck        | PASS               | Next typegen、两个包/脚本/测试和 Web 类型检查通过                                                      |
| pnpm test             | PASS               | 3 个文件、39 项测试通过                                                                                |
| pnpm verify:fixtures  | PASS               | 15 份 raw JSON、provenance 与 SHA-256 通过                                                             |
| pnpm check:boundaries | PASS               | 7 个生产源码文件通过只读源码边界检查                                                                   |
| pnpm build            | PASS               | Next 16.4.6 生产构建成功；/ 与 /_not-found 为静态页面                                                  |
| pnpm test:e2e         | PASS               | 2 项 Chromium 测试：桌面范围/无外部请求、390×844 窄屏无横向溢出                                        |
| pnpm dev              | PASS               | 本地服务成功启动于 127.0.0.1:3000；读取首页 HTTP 200，随后停止测试服务                                 |
| 主网公开 HTTP 采样    | PASS（仅单次取样） | 15 次 /info 响应成功，没有账户查询或 exchange 动作                                                     |
| GitHub Actions        | NOT_RUN            | 仅提供 workflow；未配置远程仓库，未声称云端 CI 已通过                                                  |

边界测试覆盖：exchange/未知 endpoint、非法 type、隐含 dex、额外 action、错误市场代码、异常 K 线参数、429/非 JSON/超大响应/取消/超时、WS post/未知频道、钱包签名/发送/权限变更方法的拒绝。

E2E 截图：

- [桌面](../../../output/playwright/foundation-desktop.png)
- [窄屏](../../../output/playwright/foundation-mobile.png)

截图与 Playwright HTML 报告是本地可再生输出，未加入版本控制；失败时 CI 上传相关报告。

## 3. 样本与证据界限

本次公开采样包：

[2026-11-29T10-41-25-070Z-e5328df2](../../../tests/fixtures/public/2026-11-29T10-41-25-070Z-e5328df2/manifest.json)

采集时间以各记录的 UTC 为准。观察到 xyz 和三只候选存在，且元数据、盘口、逐笔、短窗口 K 线有返回；没有据此宣告持续行情稳定、市场正常交易或用户可开仓。

真实账户样本、WS 实时消息、MetaMask/Rabby 实机连接、跨时段观察全部尚未测试。合成账户枚举文件只用于分类函数测试。

依赖、关键源码和证据文件的验收时哈希见 [source-hashes.json](source-hashes.json)。它是本地交付快照，不是已提交或已部署的 Git 版本。

### 启动入口修正（2026-11-29）

初次启动说明只补充了 Node 路径，遗漏 pnpm；原启动验证继承了 Codex 的 PATH，未覆盖普通终端。新增根目录 `pnpmw`，核对固定版本并寻找已有工具，同时为嵌套命令补齐路径；README 已统一使用 `./pnpmw`。

修正验证：`bash -n pnpmw` 通过；在 `PATH=/usr/bin:/bin`（不含 Node/pnpm）下，入口返回 pnpm 11.25.0，子命令返回 Node v24.22.3。相同受限 PATH 下运行 `./pnpmw dev` 成功，首页 HTTP 200 且包含 StockPerp；验证后已停止测试服务。本次仅修改启动脚本和文档，未重复运行应用测试。上方哈希文件保留初次交付快照，不包含本次修正。

## 4. 未解决事项

| 问题                                   | 影响                               | 后续处理                                                  |
| -------------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| userAbstraction=default 的实际生效模式 | 不能解释为 Standard 或 Unified     | S1-04；当前归类 unknown                                   |
| activeAssetData 两元素数组方向/单位    | 不能用于可靠的方向额度显示         | S1-04 核对官方说明和受测账户；不直接采用 SDK min/max 注释 |
| SDK 模式类型遗漏 dexAbstraction        | 静态 SDK 类型无法覆盖旧模式        | 自有分类保留 legacy/unknown；后续按真实响应扩展           |
| 暂无 Standard/Unified 真实账户样本     | AC-30 无法验收                     | 后续由测试者提供只读核对条件；不通过资金操作制造样本      |
| 停牌/交易限制的可靠机器可读来源        | 不能依据净入金或空簿推导可交易状态 | S2 前解决；当前产物只读                                   |
| XYZ 交易时段/节假日/公司行动来源       | 暂无可靠的盘内/盘外实时判定        | S1 明确 unknown；依赖该状态的交易规则在 S2 前验证         |
| 真实行情与账户功能尚未开发             | 当前页面只展示开发范围             | S1-02 至 S1-06                                            |
| 远程仓库与实际云端 CI                  | 当前仅本地检查证据                 | 配置远程后运行 workflow                                   |

没有阻断 S1-00/S1-01 的工程问题；上述事项均有明确后续阶段，未被标记为已解决。

## 5. 下一工作包

S1-02：实现 MarketRegistry 与完整公共响应 schema，使用已归档样本验证 null 占位、资产 ID、规则变化、同名市场及缺失字段。此后再推进 S1-03 的实时 WS 与恢复。
