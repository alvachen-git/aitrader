# Binance 钱包补充实现与检查

日期：2026-11-29（Asia/Shanghai）。范围：用户明确要求的扩展 + App 扫码，只读；不推进 S1-05，不增加交易能力。旧 S1-04 报告/快照保留为历史记录。

## 交付

- `/account` 选择 Binance Wallet 扩展（EIP-6963 / 官方 namespace / legacy）或 Binance Wallet（App 扫码），仍需主动点连接。
- 扩展与 MetaMask / Rabby 共存；按对象去重，不用最后注入的钱包替换用户选择。
- 实际官方 provider 1.1.13 懒加载，直接构造扫码 provider，已安装扩展也不替换扫码选择。无需 API key、project ID、助记词或私钥。
- 扫码会话在可销毁 iframe 内，localStorage 替换成该 iframe 专属内存 Storage；刷新不自动连接。连接成功后仍接收地址/链/断开事件。
- 取消、拒绝、错误、超时、空/无效地址、切换钱包和卸载清理旧会话；迟到响应无法恢复旧地址。初次扫码等待上限 180 秒，扩展与后续读取 15 秒。断开最多 500ms 销毁容器，远端断开通知为尽力发送。
- SDK 1.1.8 工具库中的密钥/IV 随机数补丁保留在 `patches/`：Web Crypto 取代 Math.random，运行 dist 与 src 同时修复，pnpm lock 记录补丁哈希。
- 只读白名单在 controller / 父桥 / 子桥落实；源码检查限定 SDK 导入位置。Hyperliquid 请求策略保持原状。

## 检查结果

2026-11-29 21:16–21:18 完整 `./pnpmw check` 通过：

| 检查                 | 结果                                                         |
| -------------------- | ------------------------------------------------------------ |
| 格式 / ESLint / 类型 | PASS                                                         |
| 单元 / 契约          | 240 / 240 PASS，16 个文件                                    |
| 历史公开样本         | 30 份 provenance / SHA-256 / schema PASS                     |
| 历史 WS / 零地址证据 | 校验通过；原 INCOMPLETE 保持原结论；零地址仅 SHAPES_VERIFIED |
| 只读源码边界         | 29 个生产文件 PASS                                           |
| Next 生产构建        | PASS，含 `/wallet/binance`                                   |
| Chromium E2E         | 11 / 11 PASS                                                 |
| 补丁冻结安装         | `CI=true ./pnpmw install --frozen-lockfile` PASS             |

完整检查后追加 SDK 固定宽度卡片的窄屏裁切修复与弹窗居中。重新构建通过；10 个其他浏览器用例通过，新增窄屏边界断言初次因子 iframe 的 resize 重排尚未完成而失败，改为等待布局稳定后通过。最后仅样式调整，针对二维码显示/边界/取消/只读桥接用例复验通过。

自动验证包含：独立 Binance namespace 与其他扩展共存、拒绝/超时/取消和重试、实际 SDK 的加密握手（模拟手机和 relay）、地址变更、断开、relay 清理、持久存储为空、未知消息来源拒绝、交易 RPC 拒绝，以及 390px 二维码卡片完全可见。测试用确定性随机数只由 Playwright 注入模拟子页面，生产代码使用安全随机源。

浏览器截图 `output/playwright/binance-qr-synthetic.png` 为**模拟会话**；没有保存真实二维码、真实钱包地址、session key 或手机授权。

## 真实网络冒烟检查

2026-11-29 21:17–21:19，独立 Chromium 打开本地生产页面（临时端口 3101），未扫描/授权任何钱包：

- 主动连接后实际 SDK 二维码可见：PASS。
- 主页面 `connect-session` 未持久化：PASS。
- 取消后 iframe 数量 0，主页面 localStorage 数量 0：PASS。
- `nbstream.binance.click` 探测失败；SDK 找到 `.com`、`.info`、`yshyqxx.com` 可达候选并完成二维码准备。不宣称所有网络/地区 relay 都可用。
- 浏览器控制台另有既有 favicon 404，以及同源 iframe 的 sandbox 提示。iframe 用于生命周期清理，不宣称能隔离不可信同源代码。

摘要位于 `live-relay-smoke.json`；原始 CLI 可见状态和无敏感数据的控制台日志归档于 `output/playwright/binance-live/`。该检查证明 relay / 二维码准备与取消，不证明真实手机确认成功。

## 手工验证

```bash
cd /Users/alvachen/Documents/ChatGPT/hyperliqued
./pnpmw dev
```

打开终端显示端口的 `/account`，默认 `http://127.0.0.1:3000/account`。

1. 扩展：解锁 Binance Wallet，在提供方菜单选择它，点击“連接錢包（只讀）”，允许读取地址；确认显示的是你选中的主账户。也可同时安装 MetaMask/Rabby 验证选择不串钱包。
2. 扫码：选择“Binance Wallet（App 掃碼）”，点连接，在币安 App 的钱包中使用扫一扫并确认。扫码入口不依赖浏览器扩展。
3. 分别尝试取消、拒绝、重新连接；应能恢复，取消不显示账户数据。
4. 切换账户后旧数据清除；点断开清空数据，刷新页面应为未连接。
5. 核对 Standard / Unified 来源、实际账户持仓与委托。仅允许连接提示，不应弹出签名、切链、转账或交易确认。

## 未解决 / 未验收

- 真实 Binance 扩展和真实手机 App 授权：NOT_RUN。没有用户受测设备，未用模拟结果替代实机结论。
- 真实 Standard / Unified 账户金额/仓位核对仍 NOT_RUN，沿用 S1-04 限制。
- Safari/iOS/Android 的 App 内建浏览器、手机同机 deeplink、所有旧版本钱包未验；本次扫码验收范围是桌面显示二维码 + 手机钱包扫描。
- relay 可达性依赖用户网络；SDK 的传递依赖包含弃用库，升级需连同补丁、隔离和事件行为一起复核。当前应用白名单不会让通用 SDK 在钱包侧变成强制只读授权。
- 未部署、未提交、未推送；S1-05 至 S1-07 保持原计划。
