# 钱包连接界面 v2

2026-12-01。入口：[测试网交易页](http://127.0.0.1:3150/trade)，右上角“连接钱包”。

## 方向与流程

视觉方向：沿用用户选定的深海蓝，以紧凑、清楚的钱包列表代替大篇幅工程表单；参考用户提供的 Hyperliquid 钱包列表截图。

内容顺序：选择钱包 → 查看已连接账户 → 自主启用测试网交易。每个状态只显示当前可操作的内容；授权细节放入展开项。

交互：整行点击连接、hover 提供边框反馈、等待时显示小型进度图标；减少动画设置下停用旋转。无装饰性进场、弹跳或自动跳转。

- 未连接：钱包图标、名称、进入箭头。Binance Wallet 与 Binance App 手机扫码分开；其他浏览器钱包按实际发现结果显示。
- 连接中：提示在对应钱包确认；可取消或关闭，旧连接结果不能恢复已取消状态。
- 已连接：短地址、复制按钮、一句授权说明、“启用测试网交易”和“先查看账户”。
- 交易启用：有效时间、“返回交易”和断开入口。授权结果未知时使用现有查询恢复入口。
- 拒绝或异常：可读提示替代 `disconnected`、`legacy` 等实现术语。

连接成功不自动签名或授权；只有明确点击启用后才进入原会话流程。完整的测试网范围、30 分钟有效期、本站限额与协议范围差异、密钥生命周期和同名授权替换说明，均保留在“授权详情”。订单规则、预览确认、资金校验、nonce、恢复库与网络边界没有放宽。

## 图像与资产

- [用户参考](../../output/playwright/wallet-dialog-v2/reference-hyperliquid.png)、[旧界面](../../output/playwright/wallet-dialog-v2/before-user.png)。
- [桌面选择](../../output/playwright/wallet-dialog-v2/choose-1440.png)、[手机选择](../../output/playwright/wallet-dialog-v2/choose-320.png)、[手机已连接](../../output/playwright/wallet-dialog-v2/connected-320.png)、[已启用](../../output/playwright/wallet-dialog-v2/ready-1440.png)、[英文拒绝连接](../../output/playwright/wallet-dialog-v2/rejected-en-320.png)。这些交互截图使用合成账户。
- Binance 图标复制自项目已安装的官方 `@binance/w3w-qrcode-modal@1.1.7/src/browser/assets/logo.svg`，包声明 ISC。图标用于识别对应连接方式。
- MetaMask 图标来自[官方品牌资源页](https://metamask.com/assets)下载的 [Logo Pack](https://assets.ctfassets.net/clixtyxoaeas/7zr3ud0GYjqWBDAeS8tXJo/15bf821cf3b122dbdc9f83b509b065d5/MetaMask-Logo-Pack.zip)，文件 `MetaMask/MetaMask-icon-fox.svg`，原样保存。品牌属于各自权利人，不表示合作或背书。
- 其他钱包使用 EIP-6963 提供的有限长度图片 data URI；不载入提供方给出的外部图标 URL，加载失败显示 Radix 标准钱包占位图标。

## 如何检查

1. 刷新 3150 页面，点右上角连接入口。应看到紧凑的钱包列表，没有下拉框、未连接状态码或授权长文。
2. 点所用钱包的整行即可发起连接。连接后可先查看账户，也可自行点击启用交易；不会自动请求签名。
3. 窄屏查看列表与已连接状态，按钮和文案应完整可读。“授权详情”可展开，“断开连接”回到钱包列表。

自动化范围包含钱包选择准确性、未点击不调用钱包、连接不自动授权、显式授权、断开、等待取消、Esc、拒绝恢复、图标加载，以及繁中/英文窄屏。既有交易回归继续使用合成钱包与模拟交易所。真实扩展与币安 App 在新版中的最终体验仍需用户亲自使用确认；没有代用户连接、签名或下单。

检查计数和最终浏览器交付记录见[视觉验收](../../design-qa.md)的“钱包连接 v2”部分。
