# 话题知识库（RAG）—— 羽毛笔的离线资料库

> 状态：✅ 2026-11 新增（三国杀 / 炉石传说 / 火影忍者手游 / CS 赛事 四个库）
> 与本文件配套的代码不在本仓库：它们和 `arknights-rag`、`pokemon-rag` 一样，住在
> DSH 主目录（`$DSH_HOME`，默认 `%USERPROFILE%\.dsh`）的 `<库名>-rag/` 下，
> 由 DSH 作为 stdio MCP server 拉起。本仓库只负责三件相关的事：
> 挂载行（`cordis.patch.yml`）、执行期白名单（`plugins/qq-agent-presets/qq-tool-restrict.mjs`）、
> 人格卡里的「什么时候查哪个库」（`roles/羽毛笔.md`）。

## 一、为什么用「离线库 + MCP」而不是让模型自己搜

- **成本**：一次检索只发几十到几百 token 的摘要，比连搜 3 步网页便宜一个量级。
- **稳定**：语料落地成本地 SQLite，不受站点改版 / 反爬 / 掉线影响；问答时**零出站请求**。
- **安全**：只读。没有写库、没有导入、没有联网工具；报错统一收敛，不回传路径与堆栈。
- **可控**：人格卡明确「查不到就说不知道」，避免模型凭印象编数值和届次。

## 二、四个库

| 库（目录名） | MCP serverName | 工具 | 条目 | 数据源 |
| --- | --- | --- | --- | --- |
| `sanguosha-rag` | `sanguosha-rag` | `sgs_search` / `sgs_doc` / `sgs_stats` | 276（武将 200、牌 68、规则/术语/模式/梗/赛事 8） | 萌娘百科镜像 `moegirl.uk`（Category:三国杀武将 / 三国杀游戏牌 + 固定条目）+ 自撰摘要 |
| `hearthstone-rag` | `hearthstone-rag` | `hs_search` / `hs_doc` / `hs_stats` | 约 6800（卡牌、职业索引、模式、赛事、机制） | `api.hearthstonejson.com` 简体中文可收集卡牌 + 萌娘百科镜像 + 自撰摘要 |
| `naruto-mobile-rag` | `naruto-mobile-rag` | `naruto_search` / `naruto_doc` / `naruto_stats` | 163（忍者、系统、玩法、赛事） | 萌娘百科镜像（Category:火影忍者手游）+ 自撰摘要 |
| `cs-esports-rag` | `cs-esports-rag` | `cs_search` / `cs_doc` / `cs_stats` | 54（赛事、战队、选手、沿革） | 萌娘百科镜像（Category:反恐精英竞技赛事 / 竞技团队 / 职业选手）+ 自撰摘要 |

各库 `kind` 语义：`general/card/mode/rule/term/meme`（三国杀）、`card/class/mode/mechanic/event/story`（炉石）、
`ninja/system/mode/event`（火影手游）、`event/team/player/history`（CS）。检索时可以只用 `kind` 过滤。

**「自撰摘要」条目**的正文第一行就写着「（自撰摘要，非官方原文）」——那是整理过的稳定常识
（赛制骨架、模式差异、关键词表），不是官方原文；引用时照说可以，但别当原文逐字背。

## 三、目录里有什么（每个库结构一致）

```
~/.dsh/<库名>-rag/
├─ rag.mjs          # 分词 / 建库 / 检索（node:sqlite，FTS5）
├─ build.mjs        # docs.json → <库名>.db
├─ fetch.mjs        # 抓语料 → docs.json（可重跑）
├─ mcp-server.mjs   # MCP stdio server：<tool>_search / <tool>_doc / <tool>_stats
├─ docs.json        # 语料快照（入库，便于复现与 diff）
├─ <库名>.db        # 构建产物
└─ README.md
```

检索策略（与 `arknights-rag` 同一套）：实体名直命中加权 → FTS5 短语优先、AND 兜底 →
正文子串重排 → 低于置信度下限直接丢弃（宁可「没找到」也不端噪音）。

零 npm 依赖：只用 `node:sqlite`（Node ≥ 22.5）+ 手写 JSON-RPC over stdio，因此**不需要
`npm install`**，进程启动即为一个 MCP server。

## 四、挂到 DSH 上

`$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里一段一个库（lapluma 与 desktop 两个 profile
都要加，前者是 QQ 仿真会话，后者是本机 GUI）：

```yaml
# === sanguosha-rag MCP BEGIN ===
# 三国杀资料库（本地 FTS5 索引，说明见 docs/guides/RAG_KNOWLEDGE_BASES.md）
- insert:
    - id: mcp-sanguosha-rag
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: sanguosha-rag
        transport: stdio
        command: '<DSH 运行时里的 node.exe>'
        args:
          - '<DSH_HOME>\sanguosha-rag\mcp-server.mjs'
        toolCallTimeoutMs: 60000
# === sanguosha-rag MCP END ===
```

另外三个库把 `sanguosha` 换成 `hearthstone` / `naruto-mobile` / `cs-esports` 即可。
改完必须**重启 DSH** 才生效（MCP server 在启动时拉起）。

## 五、执行期白名单

QQ 仿真会话的工具面是 fail-closed 的（见 [SECURITY_BASELINE.md](SECURITY_BASELINE.md)）：
新库不带前缀就会被守卫拒掉。`plugins/qq-agent-presets/qq-tool-restrict.mjs` 的
`SAFE_PREFIXES` 已加入：

```
mcp__sanguosha-rag__   mcp__hearthstone-rag__   mcp__naruto-mobile-rag__   mcp__cs-esports-rag__
```

改完守卫要重新生成 preset patch 并重启 DSH：

```powershell
node scripts/build-agent-preset-patches.mjs
node scripts/test-agent-preset-patches.mjs
```

## 六、重建与自查

```powershell
cd ~/.dsh/sanguosha-rag
node fetch.mjs      # 抓语料（限速 350ms/请求，萌娘镜像 429 会退避重试）
node build.mjs      # docs.json → sanguosha.db，打印条目数与体积
node -e "import('./rag.mjs').then(m=>{for(const r of m.search('关羽',{limit:3}))console.log(r.kind,r.title,'|',r.snippet.slice(0,50))})"
```

MCP 面自查（不启动 DSH 也能验）：

```powershell
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
'{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
'{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"sgs_search","arguments":{"query":"关羽"}}}'
| node ~/.dsh/sanguosha-rag/mcp-server.mjs
```

## 七、维护注意

- 抓取源只有萌娘百科镜像 `moegirl.uk`（主站 `zh.moegirl.org.cn` 在本机网络不可达）。
  镜像挂了就换源，但 `docs.json` 已经带在目录里，**检索不依赖网络**。
- 炉石卡牌来自 `api.hearthstonejson.com/v1/latest/zhCN/cards.collectible.json`；
  新版本上线后重跑 `fetch.mjs` 即可刷新卡池。
- 各库的 `docs.json` 建议一起进版本管理（体积几百 KB ~ 3 MB），这样别人重建不用再抓一次。
- 人格卡注入上限 6000 字符，「十一、话题知识库」一节只写四行工具名，别在这里展开教程——
  教程属于本文件。
