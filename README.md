# StockPerp

面向已有 Hyperliquid 用户的美股永续终端。主网应用（3000）提供只读行情与账户功能；独立测试网应用（3150）提供深海蓝交易主页，整合行情、K 线、限价下单、撤单、减仓和订单恢复。新增独立主网人工交易终端（3160），默认只读/预览，受控执行代码已实现；真实小额验收及发布尚未进行，不收 Builder 附加费。

## 主网人工交易第一版

`./pnpmw build:mainnet` 后执行 `./pnpmw start:mainnet`，打开 [3160/trade](http://127.0.0.1:3160/trade)。默认预览版不会签名或发单。运行、受控构建与剩余范围见[实现说明](docs/qa/mainnet-v1/IMPLEMENTATION.md)、[检查结果](docs/qa/mainnet-v1/REPORT.md)及[用户验证步骤](docs/qa/mainnet-v1/USER_ACCEPTANCE.md)。

日常查看已构建的本地版本，可双击项目内的 **`启动主网预览.command`**，就绪后自动打开浏览器。服务独立后台运行，关闭启动窗口不会停止；电脑重启后需再次启动。重复启动会复用同一服务，不修改主网交易权限，不使用合成测试构建，也不自动重新构建。日志在 `.local/mainnet/server.log`。如遇 `ERR_CONNECTION_REFUSED`，先重新启动此入口。

```bash
# 启动 / 查看状态 / 停止本工具启动的服务
pnpm_config_verify_deps_before_run=false ./pnpmw exec node scripts/local-mainnet.mjs start
pnpm_config_verify_deps_before_run=false ./pnpmw exec node scripts/local-mainnet.mjs status
pnpm_config_verify_deps_before_run=false ./pnpmw exec node scripts/local-mainnet.mjs stop
```

上述入口仅监听本机 `127.0.0.1:3160`，不设置开机自启。更新代码时先停止服务，再 `./pnpmw build:mainnet` 并重新启动；普通的 `start:mainnet` 仍为前台命令，需要保留其终端。

## 运行

要求 Node **24.22.3**、pnpm **11.25.0**。项目提供 `./pnpmw` 入口，优先使用终端中匹配版本的工具，缺失时自动寻找本机已有的 Codex 运行时。它会同时补齐 Node 和 pnpm 路径，并供子命令使用；无需手动 export PATH，不修改 shell 配置，不自动安装软件。项目不需要 API key、私钥或数据库。

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw --version
./pnpmw install --frozen-lockfile
./pnpmw dev
```

打开 [本地开发页](http://127.0.0.1:3000)。端口被占用时 Next 可能选择其他端口，以终端输出为准。

本机依赖已安装，可以直接执行 `./pnpmw dev`。其他机器若没有对应工具，先安装 Node 24.22.3，再使用 `npm install -g pnpm@11.25.0` 安装 pnpm；入口会核对版本并明确报错。CI 使用标准安装的 Node/pnpm，不依赖 Codex 路径。

生产模式：

```bash
./pnpmw build
./pnpmw start
```

## 独立测试网入口（S2-00 ～ S2-06）

S2 已接入短时测试网会话授权、BTC / XYZ 候选股票的 GTC 限价下单、撤单和 reduce-only 减仓。交易入口为 [测试网交易](http://127.0.0.1:3150/trade)，每单 10–100 测试 USD，Builder 费为 0。股票新开仓必须通过最新盘口、价格、持仓上限、模式与资金检查；测试网可能无双边报价。需测试网账户与测试币；收费和主网执行未开放。详见[操作与范围](docs/S2_TRADING.md)及[XYZ 验证报告](docs/qa/s2/xyz-opening/REPORT.md)。公开市场页、恢复演练与基础检查页继续保持各自的权限。

```bash
./pnpmw dev:testnet
```

打开 [测试网主页](http://127.0.0.1:3150)，自动进入 `/trade`。无需钱包即可切换 BTC / NVDA / TSLA / AMD，查看实时测试网标记价、24h 变化、成交 K 线及可展开的盘口/市场逐笔。当前市场使用 WebSocket，HTTP 负责初始化和补查；选择器其他市场使用 20 秒快照。桌面盘口宽 240px，手机为底部抽屉，默认关闭以保留大图表。持仓区显示已核对风险字段，并提供 25/50/75/100% 减仓草稿。右上角账户面板负责连接和交易会话授权；订单预览与显式确认仍分开。详见[体验包交付与验收](docs/qa/experience-v1/REPORT.md)。原公开资产与草稿检查工具保留在 [/market-check](http://127.0.0.1:3150/market-check)，主网入口继续使用 3000。

生产模式：`./pnpmw build:testnet` 后 `./pnpmw start:testnet`。浏览器验证：构建后执行 `./pnpmw test:e2e:testnet`。实际公开 API 核对：`./pnpmw probe:testnet`，生成独立证据，不查询账户或执行交易。

验证独立草稿工具：进入 `/market-check`，选 BTC，点“更新快照”，输入价格 `60000.000`、数量 `0.00100`，点“校驗並預覽”；应看到 `60000 × 0.001 = 60` 和账户/风险/费用待核对。修改输入立即清除预览；更新盘口撤销预览；最晚 30 秒到期，必须更新数据并显式重新校验。切市场清空输入，刷新页面不保留草稿。测试网盘口随时变化，单边/空盘时普通委托会明确报错。

打开[恢复演练页](http://127.0.0.1:3150/recovery-lab)：建立本地演练意图 → 模拟已发送但结果未知 → 刷新 → 选择恢复情境 → 执行模拟恢复查询。unknownOid/超时应保留未知；部分成交应显示 `0.25 / 1`，重复数据仅一笔。切合成账户不会删除原记录；在两个标签创建时，共享锁与事务只允许一个待处理意图。此页使用真实浏览器存储和合成响应，没有真实账户请求；演练库与未来执行库隔离。

详见 [接口契约](docs/S2_API_CONTRACTS.md)、[草稿规则](docs/S2_DRAFT_RULES.md)、[恢复设计](docs/S2_RECOVERY.md) 与 [S2-03 交付报告](docs/qa/s2/03/REPORT.md)。S2-04 签名适配已实现，币安扩展基础检查已有[用户实机通过记录](docs/qa/s2/04-chain-fix/USER_ACCEPTANCE.md)；App 签名待验，真实 L1 订单直签兼容性仍未解决。S2-05/06 采用短时 agent 会话；BTC 授权、挂单、撤单和成交已有用户实测，XYZ NVDA 限价挂单已有[用户实测与只读接口核对](docs/qa/s2/xyz-user-acceptance/USER_ACCEPTANCE.md)，股票成交/撤单与真实减仓仍待验。

### 钱包签名检查（S2-04）

打开 [钱包检查页](http://127.0.0.1:3150/wallet-check)，选择币安扩展或 App 扫码 → 连接 → 勾选说明 → “基礎簽名檢查（不下單）”。核对钱包弹窗的 `StockPerp Wallet Check` 后可批准或拒绝。无需测试币；本页不下单、不转账、不授权资产。显示通过只证明检查消息兼容性，不代表真实订单签名或交易通过。检查消息采用钱包当前链号（BNB Smart Chain 为 56），无需切网。Hyperliquid 的 1337 订单直签兼容路线仍未解决，基础检查通过不开放交易。详见[链标识修复报告](docs/qa/s2/04-chain-fix/REPORT.md)和[签名设计](docs/S2_SIGNING.md)。

如果 3150 已在运行，直接打开页面，不用再次启动；遇到 EADDRINUSE 表示该端口已有服务。需要重启时先在对应终端 Ctrl+C，再运行 `./pnpmw dev:testnet`。

## 验证单页终端（S1-05）

启动后打开 `/`，应进入一个已发现的可用候选，例如 [NVDA](http://127.0.0.1:3000/trade/xyz/NVDA)。首页会请求主网公开行情，不自动连接钱包。

1. 切 NVDA / TSLA / AMD，或直接打开 `/trade/xyz/TSLA`；搜索框按代码过滤。查看标题、盘口和逐笔都属于当前市场。
2. 切换 **1m / 15m / 1h**；图表可以缩放拖动，“Fit chart / 適應圖表”恢复可见窗口。Last、Mark、Oracle 独立显示，数值允许不同，无值为 —。
3. 切换 EN / 繁中。语言改变不重新连接钱包，也不改写数值。1440×900、1280×800、390×844 均可访问行情和账户；窄屏往下滚动，宽账户表格在内部横向滚动。
4. 点 Connect wallet，选择已安装扩展或 Binance Wallet · App QR，再点只读连接。查看持仓、未成交委托、余额：Standard 分开显示原生 DEX / XYZ；Unified 使用 spot 余额。未知模式明确降级，账户范围不会伪装成完整资产总览。
5. 打开 `/trade/xyz/DOES_NOT_EXIST` 应显示市场不可用；通过页面内市场切换遇到缺失/退市市场时，已有账户内容保留。全页刷新后需重新显式连接钱包。
6. 页面隐藏后暂停会话，返回时重新核对地址和同步。断网/数据变旧时显示状态；盘口失效时中价/价差为 —。频繁切市场可能触发约一分钟的读取排队，页面会提示并自动继续，无需反复刷新。

`LIVE / 已同步` 表示数据会话同步，不代表股票交易时段或协议允许开仓。外部定价时段、未确认保证金规则保持“未確認”。S1-06 已增加深度/资金费条件观察；此页没有下单、撤单、平仓入口。

检查命令为 `./pnpmw check`。模拟浏览器回归会实际等待共享请求预算窗口，因此可能运行数分钟；不能以提高预算代替等待验证。详细结果、截图和未测项见 [S1-05 报告](docs/qa/s1-05/REPORT.md)。

## 验证观察工具（S1-06）

在交易页向下滚动到 **Depth observation / 盤口深度觀察** 与 **Funding observation / 資金費觀察**，无需连接钱包。

1. 先等行情同步，再输入符合页面小数位上限的数量（如 1），切 Buy / Sell。分别消耗卖盘/买盘；显示覆盖数量、同快照中价、均价和有符号 bp 偏移。
2. 输入大于当前可见深度的数量：显示缺口和覆盖率，全部数量 VWAP 为 —；已覆盖部分仍可观察。输入超精度数量会显示错误，不自动舍入。
3. 输入 Oracle 口径名义额（如 10000），切 Long / Short；观察当前每小时费率、支付/收取与 USD 等值条件金额。当前费率可能正、负或零，不能把固定示例方向当实盘预期。
4. 切语言，输入和数值应保留；切市场，输入应清空。断网或盘口/费率源过期时，相应估算移除，恢复同步后重新计算。
5. 将浏览器缩到 390 像素，工具上下排列，可查看完整长小数。没有提交交易的按钮。

`./pnpmw check` 执行全部检查；只跑计算测试可用 `./pnpmw exec vitest run tests/unit/estimates.test.ts`。浏览器回归需要先 `./pnpmw build`，再执行 `./pnpmw test:e2e`。详细结果及限制见 [S1-06 报告](docs/qa/s1-06/REPORT.md)。

S1 待验项目与采样步骤见 [收尾清单](docs/qa/s1-07/CLOSEOUT.md)。S2-00～06 和 S2-08 实时订单/异常恢复工程已实现，测试网执行入口为 [3150/trade](http://127.0.0.1:3150/trade)：订单推送自动核对成交、撤单、持仓和费用，断线后自动补查，未知结果不重发。运行与验证见[实时恢复报告](docs/qa/s2/realtime/REPORT.md)，范围与遗留项见 [S2 计划](StockPerp_S2_Testnet_Development_Plan.md)。原 3000 主网应用仍只读；3160 主网人工交易版状态见上方说明。S2-07 收费延期，完整实机验收尚未完成。

## 故障与长时验收（S1-07）

```bash
./pnpmw check
# 只运行整页故障场景（约数分钟，包含真实预算等待）
./pnpmw test:e2e tests/e2e/faults.spec.ts
```

长时/主网观察不在普通 CI 中运行。先构建，在独立终端启动本地生产预览：

```bash
./pnpmw build
./pnpmw --filter @stockperp/web exec next start --hostname 127.0.0.1 --port 3102
```

再执行需要的检查：

```bash
# 真实公开主网：连续 60 分钟，窗口需填写当天核对依据
./pnpmw observe:terminal --seconds 3600 --window off-hours --basis '实际日期、America/New_York 时段及官方日历链接'
# 真实公开数据 + 本地 30 秒断线恢复
./pnpmw test:live
# 合成已连接账户：独立 3103 服务，连续 60 分钟
./pnpmw test:soak
# 已完成采样包的离线哈希、时长、边界与资源复核
./pnpmw verify:terminal
```

运行期间保持电脑唤醒；不要重建或替换正在受测的生产包。`--window` 本身不证明时段正确。观察输出位于 `docs/qa/s1-07/observations/`，合成长期记录位于 `connected/`；未完成的包不会被当作通过。旧失败调试样本保留，离线验证通过表示证据完整，不表示每个历史尝试都成功。

真实 Standard / Unified 验收按 [核对清单](docs/qa/s1-07/account-checklist.md) 执行；已有账户可用或钱包连接成功不等于余额/持仓/委托已核对。完整 S1 仍以 [验收矩阵](docs/qa/s1/acceptance-matrix.md) 为准。结果与未完成窗口见 [S1-07 报告](docs/qa/s1-07/REPORT.md)。

## 验证钱包与账户（S1-04）

```bash
./pnpmw dev
```

在安装 Binance Wallet、MetaMask 或 Rabby 的浏览器打开 [账户诊断页](http://127.0.0.1:3000/account)。端口以终端输出为准；如果预览浏览器没有扩展，请使用已有钱包的浏览器。

1. 先选择钱包提供方，再点“連接錢包（只讀）”。只请求连接权限，不请求签名；初次打开不读取地址，也不向 Hyperliquid 请求账户。
2. 检查原始模式、数据来源与时间。Standard 分开显示原生 DEX / XYZ 的 account value、withdrawable 和 spot 余额；Unified 以 spot 为余额来源，不叠加逐 DEX 值。`default`、旧模式、未知模式或 Portfolio Margin 有明确限制提示。
3. 切换扩展中的地址，旧地址内容立即清除；点“斷開本站連接”清空所有账户内容。刷新页面后需要重新选择并连接，成功后重新读取模式。本站断开不撤销扩展内的授权。
4. XYZ 委托显式查询 `dex:"xyz"`；空清单、失败、部分无效数据分别展示。持仓不按三个候选过滤；缺失字段为 —。窄屏表格可横向滚动。
5. 前台每 30 秒核对；隐藏时暂停，返回时先复核钱包地址再重读账户模式。没有自动签名、切链、账户模式修改或资金操作。

`/account` 是保留的繁中诊断页，完整双语交易终端位于 `/trade/xyz/<symbol>`。浏览器测试使用模拟提供方和接口；用户分别亲自确认 Standard / Unified 对照“一致”，记录为 USER_REPORTED_MATCH。后续页头图已确认币安钱包连接、`unifiedAccount` 和 spot 来源；连续补图中的 BTC / xyz:NVDA 既有条目按上下文关联 Unified，未通过地址独立比对。Standard 钱包/原始模式/条目证据及 MetaMask/Rabby 实机证据仍待补齐。

2026-11-30 补图暴露 `DEGRADED · 訂閱 6 / 確認 5` 与 `INVALID_ACCOUNT_FRAME`：已修复实际主网 `spotState` 订阅回执的解析与匹配。刷新 `/account` 后重新连接币安，等待 `LIVE · 訂閱 6 / 確認 6`，确认错误消失；每 30 秒复核时短暂 SYNCING 为既有行为。用户已确认修复后为 LIVE、确认 6/6、INVALID_ACCOUNT_FRAME 消失，记为 USER_REPORTED_PASS（同步复测），详见 [修复报告](docs/qa/s1-07/account-frame-fix/REPORT.md)。全零地址接口探针不等于真实账户验收，且该地址不保证空余额；完整 AC-30 仍未闭环。

## 币安钱包连接（S1-04 补充）

在终端的钱包弹窗或 `/account` 的提供方菜单选择：

- **Binance Wallet（扩展 / App 内建）**：安装并解锁扩展，或在币安钱包内置浏览器打开；EIP-6963 名称可能由钱包显示为英文 Binance Wallet。
- **Binance Wallet（App 扫码）**：桌面浏览器无需扩展，点连接后使用币安 App **钱包中的扫一扫**扫描二维码，并在手机确认连接。安装扩展时仍可选择扫码。

不需要 Binance API key、WalletConnect project ID 或导入私钥。扫码只确认地址连接，不请求签名。SDK 初始会话网络为 Ethereum（chainId 1），账户数据仍固定读 Hyperliquid 主网，不切链、不查询币安交易所余额。

取消扫码（或 Esc）、拒绝、超时、切换钱包和断开均清除临时会话；扫码最多等待 3 分钟，后续只读请求等待 15 秒。刷新后重新选择连接。扫码依赖币安 relay 可达，网络不可达时可关闭重试。

扫码 SDK 懒加载到独立 iframe；其存储在 iframe 内改为内存存储，销毁时关闭 relay 和计时器，避免 SDK 默认持久化或恢复旧会话。只读包装器限制三个钱包方法。依赖补丁在 `patches/`，必须与锁文件一起保留。币安扩展连接与修复后同步已有用户截图/回报；用户另已回报币安 App 手机扫码连接成功；扫码签名及完整生命周期仍未实测。历史检查见 [币安钱包检查报告](docs/qa/binance-wallet/REPORT.md)。

## 检查

验证 S1-03：

```bash
# 完全离线：测试及已经归档的 WS 观察证据
./pnpmw test
./pnpmw verify:observations

# 联网：150 秒演示 A，自动切三个市场/周期，并断开 30 秒后恢复
./pnpmw observe:markets --seconds 150 --exercise
```

诊断输出包括 Last / Mark / Oracle、数据年龄、盘口健康度、连接状态、订阅数与请求权重。`LIVE` 表示连接与同步状态，不表示每个字段都新鲜或市场可交易。超过 5 秒没有新盘口时标记 stale、停止中价/价差和观察估算资格；没有新成交不会单独导致连接失败。缺值为 JSON `null`，不补成 Mark 或 0。

预期三个候选各进入过 LIVE，30 秒断开后经过 CONNECTING / SYNCING 恢复；稳定时 6 个订阅。命令自动结束并打印证据目录，其中 `manifest.json` 标记 PASS 或 INCOMPLETE。可用 `--seconds 60` 只看默认 NVDA，最长 3600 秒；这不会自动完成 S1-07 的时间窗口验收。Ctrl+C 会停止并留下 INCOMPLETE 记录，不隐去失败样本。

`observe:markets` 仅请求主网公开行情，不连接钱包。`verify:observations` 完全离线，包含首次调试留下的 INCOMPLETE 记录；它验证保存过程与当前解析结果，不把该记录改判为通过。

验证 S1-02 不需要联网或钱包：

```bash
./pnpmw inspect:markets
./pnpmw test
```

`inspect:markets` 默认读取初次归档的 15 份主网响应，先验证 SHA-256 和响应结构，再输出 NVDA / TSLA / AMD 的资产 ID、抵押币、规则、revision 和上下文字段。结果明确标记为历史样本；不会显示为实时行情。预期三个候选均为 `found`，ID 分别为 110002 / 110001 / 110014；NVDA、TSLA 的保证金模式为 `unknown`，这是缺失字段的保守处理。退出码 1 表示候选缺失、无效、退市或上下文不可用/降级；未知保证金模式本身不阻止只读发现。

检查本轮新增样本：

```bash
./pnpmw inspect:markets tests/fixtures/public/2026-11-29T11-24-06-729Z-f1aeca08
```

首次运行浏览器测试需要安装匹配的 Chromium：

```bash
./pnpmw exec playwright install chromium
./pnpmw check
```

`./pnpmw check` 顺序运行格式、ESLint、类型、单元/契约、公开行情与账户接口证据校验、源码能力边界、生产构建和 Playwright。E2E 启动独立的生产服务于 127.0.0.1:3100，端口必须空闲，结束后自动关闭。

也可以分别执行：

```bash
./pnpmw format:check
./pnpmw lint
./pnpmw typecheck
./pnpmw test
./pnpmw verify:fixtures
./pnpmw verify:observations
./pnpmw verify:accounts
./pnpmw check:boundaries
./pnpmw build
./pnpmw test:e2e
```

单元与契约测试完全使用内存替身及已经归档的样本，不发送主网请求。E2E 访问本地页面，拦截账户 HTTP/WS 和币安 relay；扩展使用模拟 provider，扫码使用实际 SDK + 模拟手机加密握手，不连接真实钱包账户。浏览器回归拦截公开行情与账户请求；实际首页读取主网公开行情，账户请求仅在用户主动连接后发出。

## 公开只读取样

```bash
./pnpmw capture:public
./pnpmw verify:fixtures
```

采样命令会打印新目录，可将它作为 `./pnpmw inspect:markets <目录>` 的参数。两个已归档批次共 30 份响应；默认离线检查固定使用初次样本，便于复现，不自动切换成“最新行情”。

该命令顺序执行 15 次主网公开 /info 查询，写入新的 tests/fixtures/public/<UTC时间-随机后缀>/ 目录，不覆盖旧样本。包含 perpDexs、xyz 元数据/上下文、spotMeta、OI 上限、净入金诊断，以及 NVDA/TSLA/AMD 盘口、近期成交和 20 分钟 K 线。

采样需要网络；未取得完整响应会非零退出并保存失败清单。不要将失败采样包作为验收 fixture 提交。CI 禁止执行该命令。原始响应不经过 Prettier；修改原始字节会导致 hash 校验失败。

## 文档与状态

测试网连续交易基础已升级为索引记录库与共享请求预算。升级、完整历史入口、限流等待与验收边界见[本阶段报告](docs/qa/indexed-execution-v1/REPORT.md)和[人工验证步骤](docs/qa/indexed-execution-v1/USER_ACCEPTANCE.md)。

连续下单预览等待问题的复现、修复和不重置预算的验证，见[修复报告](docs/qa/continuous-admission-fix/REPORT.md)及[实际账户验证步骤](docs/qa/continuous-admission-fix/USER_ACCEPTANCE.md)。

刷新重连及双标签页使用时的进一步优化、预览缓存与发送前检查的区别，见[持续操作优化报告](docs/qa/sustained-order-flow/REPORT.md)及[验证步骤](docs/qa/sustained-order-flow/USER_ACCEPTANCE.md)。其中也保留了密集刷新授权仍触及额度的限制说明。

单账户反复撤单后再次下单的后续修复、真实滚动预算下的循环复现及验证结果，见[订单循环优化报告](docs/qa/order-cancel-cycles/REPORT.md)和[实际账户验证步骤](docs/qa/order-cancel-cycles/USER_ACCEPTANCE.md)。

- [V0.3 开工规格](StockPerp_V0.3_PRD_Tech_Spec.md)
- [接口契约与验证范围](docs/API_CONTRACTS.md)
- [依赖和架构决策](docs/DECISIONS.md)
- [S1-00 / S1-01 检查报告](docs/qa/s1/REPORT.md)
- [S1-02 实现与检查报告](docs/qa/s1-02/REPORT.md)
- [S1-03 实现与检查报告](docs/qa/s1-03/REPORT.md)
- [S1-04 实现与检查报告](docs/qa/s1-04/REPORT.md)
- [S1-05 终端与检查报告](docs/qa/s1-05/REPORT.md)
- [S1-06 观察估算与检查报告](docs/qa/s1-06/REPORT.md)
- [S1-07 故障、长时观察与交付报告](docs/qa/s1-07/REPORT.md)
- [S1 完整验收进度](docs/qa/s1/acceptance-matrix.md)

以上 S1 主网应用不提供交易、签名、授权和资金操作。S1-04 增加四类账户只读频道、扩展连接，并按用户补充要求支持币安 App 扫码。其账户数据不持久化；独立 S2 测试网的会话授权与订单恢复见前文。

## 已确定的视觉方向（2026-12-01）

客户主页采用**深海蓝**：点击图表商品名称选择品种、大图表、下方可收起记录、右侧纵向交易面板，已接入独立测试网应用。后续开发以[网站美术规范 v1.1](docs/design/VISUAL_GUIDELINES.md)和[样式变量](docs/design/deep-sea-blue.tokens.css)为基线；[离线组件示例](docs/design/index.html)保留初版布局。最新实际页面与验证见[图表优先布局](docs/design/CHART_WORKSPACE.md)，初版过程见[主页实现报告](docs/design/HOMEPAGE_IMPLEMENTATION.md)。

原规划与当前代码的核对、实机待验事项及建议开发顺序见[当前进度与下一步](docs/STATUS_AND_ROADMAP.md)。基础交易和主页已实现，不代表收费、完整实机验收、主网交易及正式发布已经完成。
