# AGENTS

本仓库的规则入口是 [RULES.md](RULES.md)（权限/安全边界与线上运维规则）和
[docs/README.md](docs/README.md)（文档索引）。

## 新版 bridge.js（线上 bridge 文件）

创建或替换新版 `bridge.js` 时，**必须保留 agent 提示行 `[[AGENT]]`**：快速通道
`fastReplyV2()` 拼 `userPrompt` 时，要保留「需要资料/工具/长期记忆时只输出
`[[AGENT]]`」这一行（线上正本见 RULES.md）。

只留 `/\[\[AGENT\]\]/` 检测正则不算数——裸标记不在文件里，线上
`C:\qq-bridge\watchdog.mjs` 会判定缺少补丁并用 `bridge.golden.js` 覆盖重启，
新版文件整份回滚。部署前先检查：

```powershell
node scripts/check-bridge-marks.mjs <候选 bridge.js>
```

完整标记清单与背景见 [RULES.md](RULES.md)「事故与兜底」。
