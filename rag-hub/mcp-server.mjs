#!/usr/bin/env node
// 六个资料库合并成一个 MCP 服务：一个 node 进程代替六个。
//
// 为什么不是"按需 spawn 后端"：实测空 node 进程 rss 40MB，把六个检索模块全 import 进来
// 之后 rss 41MB，各自查一次之后 45MB（heap 仅 7MB）。检索层是每次查询现开现关 SQLite
// （withDb），不常驻索引，所以合并的代价接近零；而六个独立进程每个固定 13MB commit，
// 那才是开销。合并既省了 5 个进程，也没有冷启动、没有回收竞态、没有并发重复拉起。
//
// 工具名保持原样（pokemon_search / arknights_operator …），只有 MCP 命名空间从
// mcp__<lib>-rag__ 变成 mcp__rag-hub__，preset 与角色卡里写的是裸工具名，不受影响。

import readline from 'node:readline'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DSH_DIR = process.env.DSH_RAG_DIR
  || path.join(process.env.USERPROFILE || 'C:/Users/Administrator', '.dsh')

const MAX_CHARS = 9000
const clip = (s) => {
  const t = String(s ?? '')
  return t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) + '\n…（已截断）' : t
}
const fmtSearch = (list) => (list.length
  ? list.map((r, i) => `${i + 1}. [${r.kind}] ${r.title}  (id=${r.id})\n   ${r.snippet}`).join('\n')
  : '没有命中。可以换个更短的关键词试试。')
const fmtDoc = (d) => (d ? `${d.title}\n${'─'.repeat(20)}\n${d.body}` : '没找到这条记录。')

// 每个库：目录、入口模块、懒加载缓存
const LIBS = {
  arknights:  { dir: 'arknights-rag',  entry: 'search.mjs' },
  pokemon:    { dir: 'pokemon-rag',    entry: 'search.mjs' },
  endfield:   { dir: 'endfield-rag',   entry: 'search.mjs' },
  deltaforce: { dir: 'deltaforce-rag', entry: 'search.mjs' },
  jjk:        { dir: 'jjk-rag',        entry: 'rag.mjs' },
  bangdream:  { dir: 'bangdream-rag',  entry: 'rag.mjs' },
}
const loaded = new Map()
async function lib(name) {
  if (loaded.has(name)) return loaded.get(name)
  const spec = pathToFileURL(path.join(DSH_DIR, LIBS[name].dir, LIBS[name].entry)).href
  const mod = await import(spec)
  loaded.set(name, mod)
  return mod
}
// 首次调用就把六个都 load 进来：实测总代价 <5MB，省掉首次查询的抖动，
// 也让"某个库坏了"能在启动时立刻从 ready 日志看出来。
async function warmAll() {
  for (const name of Object.keys(LIBS)) {
    try { await lib(name) } catch (e) { console.error(`[rag-hub] 载入 ${name} 失败：${e?.message ?? e}`) }
  }
}

const TOOLS = [
  // ── 明日方舟（8）
  {
    name: 'arknights_search',
    description: '明日方舟资料库全文检索：干员、技能、模组、材料、关卡、敌人、语音台词、档案、剧情。任何「方舟相关」问题先用它。返回标题+摘要+id，需要全文再调 arknights_doc。',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: '查询词，如「银灰」「真银斩」「异铁组」「1-7」「能天使的档案」' },
      limit: { type: 'number', description: '返回条数，默认 6，最大 20' },
      kind: { type: 'string', description: '可选，限定类型：operator/skill/module/item/stage/enemy/voice/npc/story' },
    }, required: ['query'] },
  },
  {
    name: 'arknights_story',
    description: '【问到自己时先查这个】羽毛笔（拉菲艾拉·席尔瓦）本人的剧情原文：干员密录《坚韧的羽毛》+「多索雷斯假日」全剧情。凡是问到「你/羽毛笔」的身世、父亲潘乔、义兄龙舌兰（埃内斯托）、养母、玻利瓦尔、多索雷斯、调酒师经历、过去的事，都先用它查原文再回答，别凭印象编。query 留空则返回剧情目录。',
    inputSchema: { type: 'object', properties: {
      query: { type: 'string', description: '剧情关键词，如「潘乔」「多索雷斯」「调酒」「小时候」「埃内斯托」；留空看目录' },
      limit: { type: 'number', description: '返回条数，默认 4，最大 21' },
    } },
  },
  { name: 'arknights_operator', description: '按名字取干员完整档案：职业/稀有度/特性/天赋/技能（含数值）/模组/精二属性/CV/档案故事。', inputSchema: { type: 'object', properties: { name: { type: 'string', description: '干员名，如 银灰、能天使、阿米娅' } }, required: ['name'] } },
  { name: 'arknights_voices', description: '取某个干员的语音台词（可只取某一条，如「任命助理」「交谈」「信赖」）。', inputSchema: { type: 'object', properties: { operator: { type: 'string' }, keyword: { type: 'string', description: '可选：筛选台词标题或内容，如「助理」「晋升」「闲置」' } }, required: ['operator'] } },
  { name: 'arknights_item', description: '查材料/道具：用途、描述、稀有度、掉落关卡。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'arknights_stage', description: '查关卡：编号、名称、理智消耗、掉落。', inputSchema: { type: 'object', properties: { code: { type: 'string', description: '关卡编号，如 1-7、CE-5、H5-1' } }, required: ['code'] } },
  { name: 'arknights_enemy', description: '查敌人图鉴条目：描述、能力、等级。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'arknights_doc', description: '按检索结果里的 id 取一条文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
  // ── 宝可梦（7）
  { name: 'pokemon_search', description: '宝可梦资料库全文检索：宝可梦图鉴、招式、特性、道具、属性克制。任何「宝可梦/口袋妖怪」问题先用它。返回标题+摘要+id，需要全文再调 pokemon_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「皮卡丘」「十万伏特」「雷之石」「火属性克制」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 20' }, kind: { type: 'string', description: '可选，限定类型：pokemon/move/ability/item/type' } }, required: ['query'] } },
  { name: 'pokemon_get', description: '按名字或全国图鉴编号取宝可梦完整资料：属性、分类、种族值、特性/隐藏特性、身高体重、进化链、图鉴描述、世代/捕获率。', inputSchema: { type: 'object', properties: { name: { type: 'string', description: '名字（皮卡丘 / 皮卡丘 或 pikachu）或编号（25）' } }, required: ['name'] } },
  { name: 'pokemon_move', description: '查招式：属性、分类（物理/特殊/变化）、威力、命中、PP、中文效果说明。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'pokemon_ability', description: '查特性：中文效果说明。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'pokemon_item', description: '查道具：分类、中文说明、售价。', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
  { name: 'pokemon_type', description: '查属性克制关系：攻击时克制/被抵抗/无效，防守时被克制/抵抗/免疫。', inputSchema: { type: 'object', properties: { name: { type: 'string', description: '属性名，如 火、水、龙' } }, required: ['name'] } },
  { name: 'pokemon_doc', description: '按检索结果里的 id 取一条文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
  // ── 终末地（3）
  { name: 'endfield_search', description: '《明日方舟：终末地》资料库全文检索：干员、装备、物品、敌人、系统说明、活动。任何「终末地相关」问题先用它。返回标题+摘要+id，需要全文再调 endfield_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「应龙护手」「灰芦麦」「干员」「装备制造」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 20' }, kind: { type: 'string', description: '可选，限定类型：equip/item/operator/enemy/index/page' } }, required: ['query'] } },
  { name: 'endfield_doc', description: '按检索结果里的 id 取一条终末地文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
  { name: 'endfield_stats', description: '终末地资料库的收录情况（各类目条数）。', inputSchema: { type: 'object', properties: {} } },
  // ── 三角洲行动（3）
  { name: 'deltaforce_search', description: '《三角洲行动》资料库全文检索：枪械、配件、护甲、头盔、胸挂、背包、消耗品、收集品、钥匙、曼德尔砖。任何「三角洲相关」问题先用它。返回标题+摘要+id，需要全文再调 deltaforce_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「M4A1」「炽火抑制器」「金刚防弹衣」「曼德尔砖」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 20' }, kind: { type: 'string', description: '可选，限定类型：gunRifle/gunSMG/gunShotgun/gunLMG/gunMP/gunSniper/gunPistol/armor/helmet/chest/bag/collection/consume/key/mandel' } }, required: ['query'] } },
  { name: 'deltaforce_doc', description: '按检索结果里的 id 取一条三角洲文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
  { name: 'deltaforce_stats', description: '三角洲资料库的收录情况（各类目条数）。', inputSchema: { type: 'object', properties: {} } },
  // ── 咒术回战（2）
  { name: 'jjk_search', description: '咒术回战资料库全文检索（角色、术式、剧情、歌曲等）。遇到相关话题先用它；返回标题+摘要+id，需要全文再调 jjk_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「五条悟」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 15' } }, required: ['query'] } },
  { name: 'jjk_doc', description: '按检索结果里的 id 取一条文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
  // ── BanG Dream!（2）
  { name: 'bangdream_search', description: 'BanG Dream!资料库全文检索（角色、乐队、剧情、歌曲等）。遇到相关话题先用它；返回标题+摘要+id，需要全文再调 bangdream_doc。', inputSchema: { type: 'object', properties: { query: { type: 'string', description: '查询词，如「户山香澄」' }, limit: { type: 'number', description: '返回条数，默认 6，最大 15' } }, required: ['query'] } },
  { name: 'bangdream_doc', description: '按检索结果里的 id 取一条文档的完整正文。', inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } },
]

// 分派：工具名 → 库。每个分支的检索/格式化逻辑与各库原 mcp-server.mjs 保持一致。
async function callTool(name, args = {}) {
  const a = args || {}
  switch (name) {
    // ── 明日方舟
    case 'arknights_search': {
      const m = await lib('arknights')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 20)
      return fmtSearch(m.search(String(a.query ?? ''), { limit, kind: a.kind || null }))
    }
    case 'arknights_story': {
      const m = await lib('arknights')
      const limit = Math.min(Math.max(Number(a.limit) || 4, 1), 21)
      const q = String(a.query ?? '').trim()
      const idx = () => m.storyIndex().map((s) => `- ${s.title}  (id=${s.id})`).join('\n')
      if (!q) return `剧情目录（共 ${m.storyIndex().length} 篇）：\n` + idx()
      const rows = m.search(q, { limit, kind: 'story' })
      if (!rows.length) {
        const alt = m.search(q, { limit: 3 })
        const head = '剧情原文里没直接提到这个。'
        if (!alt.length) return head + '\n剧情目录：\n' + idx()
        return head + '档案/设定里相关的：\n' + fmtSearch(alt) + '\n\n剧情目录（要读原文用 arknights_doc）：\n' + idx()
      }
      const docs = rows.map((r) => m.getDoc(r.id)).filter(Boolean)
      return clip(docs.map((d) => `${d.title}（id=${d.rid}）\n${d.body}`).join('\n\n———\n\n'))
    }
    case 'arknights_operator': {
      const m = await lib('arknights')
      const d = m.findByName('operator', String(a.name ?? '').trim())
      if (!d) return `没找到干员「${a.name}」。可以先用 arknights_search 搜一下名字。`
      return clip(fmtDoc(d))
    }
    case 'arknights_voices': {
      const m = await lib('arknights')
      const list = m.voices(String(a.operator ?? '').trim(), String(a.keyword ?? ''))
      if (!list.length) return '没找到这个干员的语音（或关键词没命中）。'
      return clip(list.map((v, i) => `${i + 1}. 【${v.title}】${v.text}`).join('\n'))
    }
    case 'arknights_item': {
      const m = await lib('arknights')
      const d = m.findByName('item', String(a.name ?? '').trim())
      return clip(d ? fmtDoc(d) : `没找到材料「${a.name}」。`)
    }
    case 'arknights_stage': {
      const m = await lib('arknights')
      const code = String(a.code ?? '').trim().toUpperCase()
      const d = m.findByName('stage', code)
      return clip(d ? fmtDoc(d) : `没找到关卡「${a.code}」。`)
    }
    case 'arknights_enemy': {
      const m = await lib('arknights')
      const d = m.findByName('enemy', String(a.name ?? '').trim())
      return clip(d ? fmtDoc(d) : `没找到敌人「${a.name}」。`)
    }
    case 'arknights_doc': {
      const m = await lib('arknights')
      const d = m.getDoc(Number(a.id))
      return clip(d ? fmtDoc(d) : `没有 id=${a.id} 的文档。`)
    }
    // ── 宝可梦
    case 'pokemon_search': {
      const m = await lib('pokemon')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 20)
      return fmtSearch(m.search(String(a.query ?? ''), { limit, kind: a.kind || null }))
    }
    case 'pokemon_get': {
      const m = await lib('pokemon')
      const raw = String(a.name ?? '').trim()
      const d = Number(raw) ? m.byDexId(Number(raw)) : m.findByName('pokemon', raw)
      return clip(d ? fmtDoc(d) : `没找到宝可梦「${a.name}」。`)
    }
    case 'pokemon_move': {
      const m = await lib('pokemon')
      const d = m.findByName('move', String(a.name ?? '').trim())
      return clip(d ? fmtDoc(d) : `没找到招式「${a.name}」。`)
    }
    case 'pokemon_ability': {
      const m = await lib('pokemon')
      const d = m.findByName('ability', String(a.name ?? '').trim())
      return clip(d ? fmtDoc(d) : `没找到特性「${a.name}」。`)
    }
    case 'pokemon_item': {
      const m = await lib('pokemon')
      const d = m.findByName('item', String(a.name ?? '').trim())
      return clip(d ? fmtDoc(d) : `没找到道具「${a.name}」。`)
    }
    case 'pokemon_type': {
      const m = await lib('pokemon')
      const t = m.typeChart(String(a.name ?? '').trim())
      return t ? `${t.title}\n${'─'.repeat(20)}\n${t.body}` : `没找到属性「${a.name}」。`
    }
    case 'pokemon_doc': {
      const m = await lib('pokemon')
      const d = m.getDoc(Number(a.id))
      return clip(d ? fmtDoc(d) : `没有 id=${a.id} 的文档。`)
    }
    // ── 终末地
    case 'endfield_search': {
      const m = await lib('endfield')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 20)
      return fmtSearch(m.search(String(a.query ?? ''), { limit, kind: a.kind || null }))
    }
    case 'endfield_doc': {
      const m = await lib('endfield')
      const d = m.getDoc(Number(a.id))
      return d ? clip(fmtDoc(d)) : `没有 id=${a.id} 的文档。`
    }
    case 'endfield_stats': {
      const m = await lib('endfield')
      const s = m.stats()
      return `共 ${s.total} 条：\n` + s.rows.map((r) => `  ${r.kind}  ${r.n}`).join('\n')
    }
    // ── 三角洲行动
    case 'deltaforce_search': {
      const m = await lib('deltaforce')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 20)
      return fmtSearch(m.search(String(a.query ?? ''), { limit, kind: a.kind || null }))
    }
    case 'deltaforce_doc': {
      const m = await lib('deltaforce')
      const d = m.getDoc(Number(a.id))
      return d ? clip(fmtDoc(d)) : `没有 id=${a.id} 的文档。`
    }
    case 'deltaforce_stats': {
      const m = await lib('deltaforce')
      const s = m.stats()
      return `共 ${s.total} 条：\n` + s.rows.map((r) => `  ${r.kind}  ${r.n}`).join('\n')
    }
    // ── 咒术回战 / BanG Dream!
    case 'jjk_search': {
      const m = await lib('jjk')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 15)
      const list = m.search(String(a.query ?? ''), { limit })
      if (!list.length) return '没有命中。换一个更短的关键词试试（角色名、乐队名、术式名）。'
      return list.map((r, i) => `${i + 1}. [${r.kind}] ${r.title}  (id=${r.id})\n   ${r.snippet}`).join('\n')
    }
    case 'jjk_doc': {
      const m = await lib('jjk')
      const d = m.getDoc(Number(a.id))
      return clip(d ? `${d.title}\n${'─'.repeat(20)}\n${d.body}` : `没有 id=${a.id} 的文档。`)
    }
    case 'bangdream_search': {
      const m = await lib('bangdream')
      const limit = Math.min(Math.max(Number(a.limit) || 6, 1), 15)
      const list = m.search(String(a.query ?? ''), { limit })
      if (!list.length) return '没有命中。换一个更短的关键词试试（角色名、乐队名、术式名）。'
      return list.map((r, i) => `${i + 1}. [${r.kind}] ${r.title}  (id=${r.id})\n   ${r.snippet}`).join('\n')
    }
    case 'bangdream_doc': {
      const m = await lib('bangdream')
      const d = m.getDoc(Number(a.id))
      return clip(d ? `${d.title}\n${'─'.repeat(20)}\n${d.body}` : `没有 id=${a.id} 的文档。`)
    }
    default:
      throw new Error(`未知工具：${name}`)
  }
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const replyError = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  const raw = line.trim()
  if (!raw) return
  let msg
  try { msg = JSON.parse(raw) } catch { return }
  const { id, method, params } = msg
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'rag-hub', version: '1.0.0' },
        })
        break
      case 'notifications/initialized':
      case 'initialized':
        break
      case 'ping':
        reply(id, {})
        break
      case 'tools/list':
        reply(id, { tools: TOOLS })
        break
      case 'tools/call': {
        // tools/call 是异步分派（库是懒加载的），其余方法保持同步应答。
        const text = await callTool(params?.name, params?.arguments ?? {})
        reply(id, { content: [{ type: 'text', text }] })
        break
      }
      case 'resources/list':
        reply(id, { resources: [] })
        break
      case 'prompts/list':
        reply(id, { prompts: [] })
        break
      default:
        if (id !== undefined) replyError(id, -32601, `method not found: ${method}`)
    }
  } catch (e) {
    if (id !== undefined) replyError(id, -32000, String(e?.message ?? e))
    else console.error('[rag-hub]', e?.message ?? e)
  }
})

process.on('uncaughtException', (e) => console.error('[rag-hub] uncaught:', e?.message ?? e))
warmAll().then(() => {
  console.error(`[rag-hub] ready · ${TOOLS.length} tools · ${loaded.size}/${Object.keys(LIBS).length} libs`)
})
