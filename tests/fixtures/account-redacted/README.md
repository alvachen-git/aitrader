# 账户样本：待采集

本目录尚无真实账户样本。开发过程中不通过开仓、转账或修改账户模式制造样本。

S1-04 已完成工程与模拟验证；S1-07 真实验收仍需要：

- 一个 Standard 主账户与一个 Unified 主账户的只读核对。
- 至少覆盖已有持仓或未成交委托，以及原生 perp DEX 和 xyz 的不同状态。
- 明确用户同意使用的测试地址；落盘版本脱敏并记录脱敏规则。

完整合成账户/模式/故障用例在 ../synthetic/accounts.json 与 account-modes.json，不证明任何真实余额、持仓或钱包连接。全零地址 HTTP/WS 形态探针保存在 docs/qa/s1-04/zero-address，实际有余额返回；它不是可用的 Standard/Unified 测试者样本。
