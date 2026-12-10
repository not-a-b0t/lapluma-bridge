# rag-hub — 六个资料库合并的 MCP 服务

一个 node 进程提供 **25 个只读检索工具**，代替原先六个独立的 MCP 进程：
arknights-rag(8) · pokemon-rag(7) · endfield-rag(3) · deltaforce-rag(3) · jjk-rag(2) · bangdream-rag(2)。

## 为什么合并

原来每个库一个 node 进程，各自固定约 13MB commit，六个合计约 80MB。
但二十天里全部 RAG 工具只被调用过 6 次（tool-calls.jsonl 全量 3375 条里）。

实测检索层结构：每个 `search.mjs` / `rag.mjs` 都是 `withDb` 模式，**每次查询现开现关 SQLite**，
不常驻索引。所以：

| 场景 | rss |
|---|---|
| 空 node 进程 | 40MB |
| import 六个库之后 | 41MB |
| 六个库各真查一次之后 | 45MB（heap 仅 7MB） |
| 线上 hub 进程（软链后） | 10.7MB ws / 14MB commit |

合并的代价接近零。收益：省掉 5 个进程，且**不需要"按需拉起"**那套冷启动、idle 回收、并发重复启动的竞态。

## 工具名不变

preset 与角色卡里写的是裸工具名（`arknights_search`、`endfield_search`、`pokemon_get` …），
合并后这些名字一个没改，只有 MCP 命名空间从 `mcp__<lib>-rag__` 变成 `mcp__rag-hub__`。

## 新增一个库：改三处，只改这一个文件

以加一个 `fate-rag` 为例。

### ① `LIBS` 表（第 30 行起）

```js
const LIBS = {
  arknights:  { dir: 'arknights-rag',  entry: 'search.mjs' },
  // …
  bangdream:  { dir: 'bangdream-rag',  entry: 'rag.mjs' },
  fate:       { dir: 'fate-rag',       entry: 'search.mjs' },   // ← 加这一行
}
```

- `dir`：库目录名，拼接在 `DSH_RAG_DIR`（默认 `%USERPROFILE%\.dsh`）之下
- `entry`：入口模块。检索函数在 `search.mjs` 就用 `search.mjs`；在 `rag.mjs` 就用 `rag.mjs`
- 环境变量 `DSH_RAG_DIR` 可覆盖根目录（本地测试用）

### ② `TOOLS` 数组（第 54 行起）

按现有格式追加工具声明。**描述里写清"什么时候该用它"**，这是模型选工具的唯一依据：

```js
{ name: 'fate_search', description: 'Fate 资料库全文检索：从者、宝具、技能。遇到相关话题先用它；返回标题+摘要+id，需要全文再调 fate_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「阿尔托莉雅」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 15' } }, required: ['query'] } },
{ name: 'fate_doc', description: '按检索结果里的 id 取一条文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
```

### ③ `callTool` 分派（第 104 行起，`default` 之前）

```js
case 'fate_search': {
  const m = await lib('fate')
  const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 15)
  const list = m.search(String(a.query ?? ''), { limit })
  if (!list.length) return '没有命中。换一个更短的关键词试试。'
  return list.map((r, i) => `${i + 1}. [${r.kind}] ${r.title}  (id=${r.id})\n   ${r.snippet}`).join('\n')
}
case 'fate_doc': {
  const m = await lib('fate')
  const d = m.getDoc(Number(a.id))
  return clip(d ? `${d.title}\n${'─'.repeat(20)}\n${d.body}` : `没有 id=${a.id} 的文档。`)
}
```

## 不用改的地方

| 项 | 原因 |
|---|---|
| `~/.dsh/profiles/web/cordis.patch.yml` | 仍是同一个 `mcp-rag-hub`，不会新增 MCP 进程 |
| `qq-tool-restrict.mjs` 白名单 | 前缀 `mcp__rag-hub__` 已覆盖全部工具 |
| preset / 角色卡 | 写的是裸工具名，与命名空间无关 |
| `DSH` 重启 | 还是要重启（stdio 进程会重新 fork），但这是唯一一次 |
| 独立的 `mcp-server.mjs` | 不用再写。旧库目录里的可以留着不删，hub 只读它的 `search.mjs`/`rag.mjs` |

## 库的接口约定

hub 只依赖四个导出函数，与现有六个库完全一致：

```js
search(query, { limit, kind })  // → [{ id, kind, title, snippet, score }]
getDoc(id)                      // → { rid, title, body } | null
findByName(kind, name)          // → { rid, title, body } | null   （可选，没用到就不需要）
stats()                         // → { total, rows: [{ kind, n }] } （可选）
```

新库只要满足这个签名就能挂进来，内部用 SQLite、JSON、内存数组都无所谓。

## 已验证

2026-12-06 用沙箱做了一次完整的"加库"演练（`tmp/fake-rag-test`）：
造了一个只读 JSON 的假库 `fate-rag`（3 条文档），按上面三步加进 hub 副本，
用 `DSH_RAG_DIR` 指向沙箱启动：

```
tools=28                      （原 25 + 新增 3）
fate_search   → 1. [servant] Saber · 阿尔托莉雅  (id=1)
fate_servant  → Saber · 阿尔托莉雅 ────── 不列颠的传说之王…
fate_doc      → 誓约胜利之剑 ────── 对城宝具，将魔力转化为光之斩击
arknights_search → 正常（原有库未受影响）
pokemon_search   → 正常
未知工具          → 正确返回 JSON-RPC error
```

同时 stderr 打出 `[rag-hub] 载入 endfield 失败：Cannot find module …`（沙箱里没造这个库），
**其余 27 个工具照常工作** —— 这就是单库故障隔离。

## 两个需要注意的风险

### 1. 白名单变宽了

原来白名单是六条独立前缀，现在合并成一条：

```js
// 改前
'mcp__pokemon-rag__', 'mcp__arknights-rag__', 'mcp__bangdream-rag__',
'mcp__jjk-rag__', 'mcp__endfield-rag__', 'mcp__deltaforce-rag__',
// 改后
'mcp__rag-hub__',
```

原注释写着"若日后给该 MCP 加了写入/导入工具，必须同步收紧前缀"。合并后这条约束面变宽了：
**以后往 hub 里加带写入能力的库（导入、删库、重建索引），`mcp__rag-hub__` 会一并放行它。**

当前 hub 里 25 个工具全部只读（search / get / doc / stats / 名录查询），没有写入路径，所以现在是安全的。

要加写入类库时，两个做法：
- **推荐**：给 hub 分两个 serverName（`rag-hub` 只读 + `rag-hub-write` 写入），白名单只放行前者；
- 或把白名单从前缀改成逐个工具名列举（每次加库都要同步改两处）。

### 2. hub 本身是单点

原来崩掉一个库只丢那个库的工具；现在 hub 进程崩了，25 个工具一起消失。
缓解：
- `cordis.patch.yml` 里保留 `toolCallTimeoutMs: 60000`
- DSH 的 mcp-client 有 reconnect 机制
- 要更强隔离就按上面说的拆两个 serverName

## 运行

```
node C:\qq-bridge\rag-hub\mcp-server.mjs
```

由 DSH 的 mcp-client 作为 stdio 子进程拉起，父进程即 DSH。
启动时 `warmAll()` 会把所有库 import 一遍（总代价 <5MB），
并在 stderr 打一行：`[rag-hub] ready · 25 tools · 6/6 libs`。
某个库载入失败会有单独一行，不影响其他库。

## 相关文件

- 实现：`C:\qq-bridge\rag-hub\mcp-server.mjs`
- 注册：`C:\Users\Administrator\.dsh\profiles\web\cordis.patch.yml` 的 `mcp-rag-hub` 条目
- 白名单：`C:\qq-bridge\plugins\qq-agent-presets\qq-tool-restrict.mjs` 的 `SAFE_PREFIXES`
- 各库源码（保留不动）：`C:\Users\Administrator\.dsh\<lib>-rag\`
