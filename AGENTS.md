# AGENTS

本仓库的规则入口是 [RULES.md](RULES.md)（权限/安全边界与线上运维规则）和
[docs/README.md](docs/README.md)（文档索引）。

## 改 `src/bridge.js` 前：先对齐线上正在运行的版本

线上 `C:\qq-bridge\src\bridge.js` 会被线上 DSH 原会话**直接、实时**修改，这些改动不一定
经过本仓库；仓库里的 `src/bridge.js` 也可能已经重构过（和线上跑的不是同一份内容）。直接拿
仓库版当基准改，会把线上正在跑的功能整段覆盖掉。

动 `src/bridge.js` 前，按这个顺序做：

1. 从部署机取回**当前正在运行**的 `C:\qq-bridge\src\bridge.js`，记下它的
   `Get-FileHash -Algorithm SHA256` 和修改时间，作为这次改动的基准。
2. 和分支里的 `src/bridge.js` 对比：

   ```powershell
   git diff --no-index <线上副本> src/bridge.js
   ```

   线上独有、仓库没有的改动，就是线上实际在跑的功能：要么逐段带进这次改动，要么在 PR 里
   写清为什么可以丢弃。不能因为仓库版里没有就当作不存在。
3. 改完照旧跑 `node scripts/check-bridge-marks.mjs <候选 bridge.js>`，再按
   [RULES.md](RULES.md)「替换线上 bridge.js」的步骤替换线上文件。
4. PR 说明里写清基准版本的时间与 SHA256，以及线上独有的改动怎么处理。

取不到线上运行版时，不要凭仓库版直接改 `bridge.js`：先停下来，把缺的前提说明白。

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

## 配置层与拆分

- `src/bridge-config.js` 是 `config.json` 读取/归一/原子回写的**唯一入口**：默认值、旧配置兼容、
  `QQ_BRIDGE_CONFIG` / `QQ_BRIDGE_STATE_DIR` 部署路径都在这里。不要在 `bridge.js` 里再抄一份默认值。
- 继续拆分 `main()` 时，上面 7 个 watchdog 标记所在的代码（尤其 `fastReplyV2` 的 agent 提示行）
  **不能搬出 `bridge.js`**：线上 watchdog 只扫这个文件。搬任何一段前先跑
  `node scripts/check-bridge-marks.mjs src/bridge.js` 确认标记仍齐全。
- 服务器部署方式见 [docs/guides/SERVER_DEPLOY.md](docs/guides/SERVER_DEPLOY.md)。
