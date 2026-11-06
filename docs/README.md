# 文档索引（docs/README.md）

> 根目录只留 `README.md` / `README.en.md` / `RULES.md` 三个文档，其余全部在本目录下。
> 仓库目录结构与 `scripts/` 命名约定见 **[FOLDER_MAP.md](FOLDER_MAP.md)**。
> 根目录另有 `AGENTS.md`：给编码 agent 的规则入口（新版 bridge 文件保留 agent 提示行 `[[AGENT]]`、改 `bridge.js` 前先对齐线上运行版），不是文档。
>
> **状态标记**：✅ 仍然有效（按它做就对） · ⚠️ 部分过时（见备注） · 🗄️ 已被取代（保留作背景）
>
> **可见性标记**：🔗 随仓库公开（GitHub 上可点开） · 🏠 只在本机（被 `.gitignore` 排除，
> GitHub 上没有这个文件）。本索引对 🏠 条目只写路径、不做链接，避免公开仓库里出现死链。

---

## guides/ —— 面向使用者 / 运维

| 文档 | 一句话说明 | 状态 | 可见性 |
| --- | --- | --- | --- |
| [guides/DSH_SETUP.md](guides/DSH_SETUP.md) | DSH 端安装说明：`qq-chat` / `qq-chat-v2` preset 与三个 MCP server 怎么挂到目标设备的 DSH 上 | ✅ | 🔗 |
| [guides/RAG_KNOWLEDGE_BASES.md](guides/RAG_KNOWLEDGE_BASES.md) | **话题知识库（RAG）**：三国杀 / 炉石传说 / 火影忍者手游 / CS 赛事 四个离线库的目录结构、数据源、DSH 挂载行、执行期白名单前缀与重建自查步骤 | ✅ 2026-11 新增 | 🔗 |
| [guides/SERVER_DEPLOY.md](guides/SERVER_DEPLOY.md) | **服务器部署（Linux + systemd）**：SnowLuma/DSH 拓扑、仓库外配置与运行数据（`QQ_BRIDGE_CONFIG` / `QQ_BRIDGE_STATE_DIR`）、systemd 单元、上线前自检、升级回滚与安全清单 | ✅ 2026-11 新增 | 🔗 |
| [guides/DSH_021_ADAPTATION.md](guides/DSH_021_ADAPTATION.md) | **DSH 0.2.1 适配改动记录**（0.2.0 → 0.2.1）：两处真实断裂——P0 `{{cwd}}` 提示词变量被删（每回合直接 error、QQ 完全不回）、P1 `working_directory` 进全局层；含协议面零漂移的实测结论与逐条「判定无需改动」表 | ✅ **最新**；升级 DSH 前先看 §6 的增量清单 | 🔗 |
| [guides/DSH_020_ADAPTATION.md](guides/DSH_020_ADAPTATION.md) | **DSH 0.2.0 适配改动记录**（v0.1.7 → v0.2.0）：逐条列出为适配 0.2.0-rc.2 做的改动（现象/为什么必须改/证据/怎么验证），并单列「复核后判定兼容、因此没改」的部分 | ✅ 仍有效（0.2.1 未推翻其中任何结论）；升级 DSH 前先读 §10 的操作清单 | 🔗 |
| [guides/SECURITY_BASELINE.md](guides/SECURITY_BASELINE.md) | **安全基线与威胁模型**：威胁主体、已实现的边界（准入/工具面/出站/控制台/落盘/网络）、已知残余风险、发布前回归清单、改动检查单 | ✅ **改动安全相关代码前必读** | 🔗 |
| [guides/PRIVACY.md](guides/PRIVACY.md) | **发布前隐私检查**：扫真实 QQ 号/群号/本机路径/令牌，命中后的三种处置，以及本机专用规则文件 | ✅ **发布前硬性一步** | 🔗 |
| [guides/TOKEN_USAGE_CONSOLE.md](guides/TOKEN_USAGE_CONSOLE.md) | 控制台「令牌与花费」看板：数据来源、计价口径（峰谷分时）、API、配置 | ✅ | 🔗 |
| [guides/CONSOLE-UI-TESTING.md](guides/CONSOLE-UI-TESTING.md) | 控制台离线预览（`npm run preview:console`）与离线浏览器回归（`npm run test:console-ui`）怎么用 | ✅ 自 `scripts/` 移入 | 🔗 |
| [guides/SVG_RENDER.md](guides/SVG_RENDER.md) | SVG 画图 / 做视频（`qq_svg`）：触发词与 `qq_draw` 的分工、服务器端渲染链路、参数与安全上限、部署与自检 | ✅ 2026-11-03 新增 | 🔗 |
| [guides/STICKER_ORDER.md](guides/STICKER_ORDER.md) | **收藏表情按分类重排**：`scripts/reorder-stickers.mjs` 的用法、面板顺序 ↔ 数组顺序的取反语义、计划文件格式与回滚 | ✅ 2026-11-06 新增 | 🔗 |
| guides/PROJECT_GUIDE.md | **权威项目说明书**（约 113 KB / 1450+ 行）：架构、内外核划分、数据流、配置全解、安全机制、调试与改进指南 | ✅ **唯一权威版本**（另一份同名精简版已归档到 legacy） | 🏠 |
| guides/VOICE.md | 语音发送全解：独立工具（`voice-tool/` 的图形界面与命令行）、桥接 CLI、AI 工具、控制台面板，以及**工具拆出后的配置解析顺序** | ✅ 2026 整理时已更新 | 🏠 |

> 🏠 两篇被 `.gitignore` 排除的原因：它们扫出过多份含本机真实路径的内容（见 [FOLDER_MAP.md](FOLDER_MAP.md)
> 第三节与 `.gitignore` 第 51–64 行）。对公开读者，`docs/README.md` 就是唯一入口。

## reference/ —— 参考数据

| 文件 | 内容 | 可见性 |
| --- | --- | --- |
| [reference/snowluma-tools.json](reference/snowluma-tools.json) | SnowLuma API 工具清单快照（190 项：名称 / 是否只读 / 参数 / 摘要），维护 `qq_*` MCP 工具与守卫名单时对照；仓库内无代码引用 | 🔗 |

## 仅本机可见的内部文档（🏠 不入库）

> 以下路径都写在仓库的 ignore 规则里；`git add` 会被 `.gitignore` 直接挡下，GitHub 上也没有这些文件。
> 想放到公开仓库的新文档请放 `docs/guides/`。

### design/ —— 设计与规划（读设计意图用）

| 文档路径 | 一句话说明 | 状态 |
| --- | --- | --- |
| `design/GEN2_SIMULATION_PLAN.md` | 二代仿真（`reserved2`）「一切皆工具」实施计划：WakeConfig 唤醒调度、MCP 工具集、控制台参数、`qq-chat-v2` preset | ⚠️ 骨架/API/调度/MCP/UI 均已落地，文中「状态：实施中」与残留 TODO 以当前代码为准 |
| `design/SOCIAL_MODE_PLAN.md` | 一代仿真模式（`reserved`）的头脑风暴定案：规则引擎管「何时说」、LLM 管「说什么」 | ⚠️ 描述的一代状态机已实现；`reserved2` 已是默认模式，设计背景仍有效 |
| `design/DSH_QQ_TOOLS_PLAN.md` | 「一切皆工具」总路线与交接文档：当前能力盘点、安全性设计、分阶段计划 | ⚠️ 阶段计划大部分已完成，作为路线/安全设计参考仍有效 |
| `design/真人语感策略.md` | 拟人化策略：短句碎片、接梗、错别字、话题漂移、选择性沉默、括号用法 | ⚠️ 文首已自注：部分「现状」写于旧版随机分句时期 |

### research/ —— 调研记录（结论可直接引用，过程可能过时）

| 文档路径 | 一句话说明 | 状态 |
| --- | --- | --- |
| `research/SnowLuma功能调研.md` | SnowLuma 除「OneBot WS + 基础收发」之外还有哪些 QQ 相关功能与机制（API 面、可扩展点） | ✅ 调研对象 v1.14.9；换 SnowLuma 大版本后需复核 |
| `research/RESEARCH_QQ_MESSAGE_DND.md` | QQ 群「消息免打扰」到底影响不影响 SnowLuma 收发消息 —— 结论：不影响，只是不提醒 | ✅ |
| `research/RESEARCH_SNOWLUMA_EMOJI_STICKER.md` | SnowLuma 的表情包/收藏表情能力（`fetch_custom_face*` 等），本仓库收藏表情功能的依据 | ✅ |
| `research/LOCAL_MODEL_SIZING.md` | 若要本地复刻：本项目对模型的真实负载、显存门槛、27–35B 起步、双 3090 是性价比拐点 | ✅ 调研日期 2026-09-17 |

### audits/ —— 审查 / 体检 / 优化报告（按时间读，越新越权威）

| 文档路径 | 一句话说明 | 状态 |
| --- | --- | --- |
| `audits/AUDIT_FIXES_2026-09-20.md` | **那一轮（第二轮）三路并行审计与修复记录**：桥接内核 / 控制台与打包 / 文档基线；逐条列出已修、已确认无问题、列为规划 | ✅（取代 `CODE_AUDIT` 的结论） |
| `audits/CODE_AUDIT_2026-09-20.md` | 同日较早的代码体检（P0/P1/P2/P3 清单与实现细节、指标统计：monolith 度量、重复代码盘点） | ⚠️ **多数已修**：修复状态以 AUDIT_FIXES 为准；本文的实现细节与度量仍有参考价值 |
| `audits/AUDIT_REPORT_2026-09-20.md` | 全项目体检：四条独立审计线（状态机与重连、安全边界、健壮性与资源、配置/脚本/文档一致性）+ 按影响排序的修复 | ✅ 结论仍有效（取代 2026-09-18 那份） |
| `audits/CONSOLE_FEATURES_REPORT.md` | 控制台功能增强：人格管理、两层提示词（仿真层/人格层）、DSH 思考强度 | ✅ |
| `audits/CONSOLE_UI_REDESIGN_REPORT.md` | 控制台改版报告：九页导航 + 全局搜索 + 浅色/深色主题，纯前端改造 | ⚠️ 页数已增至 10（新增「令牌与花费」），其余仍有效 |
| `audits/TOKEN_OPTIMIZATION.md` | `reserved2` 的 token 开销优化与消息水位协议、升级与回退说明（README 直接引用它） | ✅ |
| `audits/TOKEN_COST_ANALYSIS.md` | token 成本实测档案与优化清单（含本文档形成时的个人用量数据） | ⚠️ 数据是当时的实测快照；具体数字别当现值 |

### legacy/ —— 历史归档（**不要照着做**，留作背景与追溯）

| 文档路径 | 一句话说明 | 为什么归档 |
| --- | --- | --- |
| `legacy/PROJECT_GUIDE.public-condensed.md` | 面向公开仓库的**精简版**项目说明书（约 375 行、10 节） | 🗄️ **被 `guides/PROJECT_GUIDE.md` 取代**：内容更全的那份持续更新到 2026-09-11；精简版只覆盖早期 10 节。**未删除**，保留以便需要对外发布脱敏版时取用 |
| `legacy/AUDIT_REPORT_2026-09-18.md` | 2026-09-18 的架构审查与修复报告（基线 `3c54e6b`，P0~P3 清单） | 🗄️ **被 `audits/AUDIT_REPORT_2026-09-20.md` 取代**：后者是同一代码库的更新一轮体检，已覆盖前者的待办 |
| `legacy/ARCH_REVIEW.md` | 2026-08-18 的架构审查：严重 #1~#6、中等 #7~#15、轻微 #16~#20、新增 #21~#30 | 🗄️ **问题已全部修复**：文首两份「修复状态」清单逐条标 ✅，属已结案的历史记录 |

---

## 想找什么 → 去哪看

| 我想…… | 看这个 |
| --- | --- |
| 搞懂整体架构 / 全部配置项 | `guides/PROJECT_GUIDE.md` 🏠 |
| 在新设备上把 qq-bridge 接进 DSH | [guides/DSH_SETUP.md](guides/DSH_SETUP.md) 🔗 |
| 部署到 Linux 服务器 / systemd 托管 | [guides/SERVER_DEPLOY.md](guides/SERVER_DEPLOY.md) 🔗 |
| 发语音 / 换 QQ 账号后语音工具 401 | `guides/VOICE.md` 🏠（独立工具在仓库上一级 `../voice-tool/`） |
| 看 AI 烧了多少钱 / 计价口径 | [guides/TOKEN_USAGE_CONSOLE.md](guides/TOKEN_USAGE_CONSOLE.md) 🔗、`audits/TOKEN_COST_ANALYSIS.md` 🏠 |
| 改控制台界面并做离线回归 | [guides/CONSOLE-UI-TESTING.md](guides/CONSOLE-UI-TESTING.md) 🔗、`audits/CONSOLE_UI_REDESIGN_REPORT.md` 🏠 |
| 改代码前先知道有哪些坑 | [guides/DSH_020_ADAPTATION.md](guides/DSH_020_ADAPTATION.md) 🔗（最新适配记录见 [DSH_021](guides/DSH_021_ADAPTATION.md)） |
| 动安全相关代码 / 做发布前检查 | [guides/SECURITY_BASELINE.md](guides/SECURITY_BASELINE.md) 🔗、[guides/PRIVACY.md](guides/PRIVACY.md) 🔗 |
| 知道某个目录/脚本是干什么的 | [FOLDER_MAP.md](FOLDER_MAP.md) 🔗 |
| 权限边界与安全承诺 | [../RULES.md](../RULES.md) 🔗 |
| 这个项目要往哪走（QSH） | 上位目录的 `../../QSH-plan/`（总索引 `README.md`；另有工具面/技能/云部署/新仓库与官网四份专项）🏠 |
