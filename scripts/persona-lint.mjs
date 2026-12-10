// persona-lint.mjs —— 人设卡自检
// 用法：node persona-lint.mjs [--json]
// 退出码：A 级命中 1，否则 0。
//
// 判据来自 skill `persona-card-audit` 的 A/B/C 三级清单，加上一条本项目实测补的 B5：
// 同一规则在 persona 与 FAST_FIXED_PROMPT 各写一遍，是过去五周绕四圈的最小单位。
import fs from 'node:fs'

const ROOT = 'C:/qq-bridge/'
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }

const persona = read(ROOT + 'fast-persona.md')
const extra = read(ROOT + 'fast-persona-extra.md')
const rules = read(ROOT + 'fast-rules.md')
const bridge = read(ROOT + 'src/bridge.js')

// 从 bridge.js 里取 FAST_FIXED_PROMPT 的真实文本
function pickFixed(src) {
  const i = src.indexOf('const FAST_FIXED_PROMPT = "')
  if (i < 0) return ''
  const start = src.indexOf('"', i + 26) + 1
  let j = start, esc = false
  for (; j < src.length; j++) {
    const c = src[j]
    if (esc) { esc = false; continue }
    if (c === '\\') { esc = true; continue }
    if (c === '"') break
  }
  try { return JSON.parse('"' + src.slice(start, j) + '"') } catch { return '' }
}
const fixed = pickFixed(bridge)

const cn = (s) => (s.match(/[\u4e00-\u9fff]/g) || []).length
const HITS = []          // {level, id, name, detail}
const add = (level, id, name, detail) => HITS.push({ level, id, name, detail })

// ── A1 固定台词：引号里像是「她会说的话」的
const PROPER = new Set(['再来一杯', '博士', '拉珐', '席尔瓦小姐', '小羽毛', '小渡鸦', '羽毛笔', '我', '她', '你', '羽毛'])
const quoted = (persona.match(/「[^」]{2,30}」/g) || []).map((x) => x.slice(1, -1))
const lines = quoted.filter((q) => !PROPER.has(q.trim()) && !/^[A-Za-z\s\d]+$/.test(q))
if (lines.length > 5) {
  add('A', 'A1', '固定台词', `persona 里有 ${lines.length} 处引号内容像台词（阈值 5）：${lines.slice(0, 8).map((x) => '「' + x + '」').join(' ')}`)
}

// ── A2 完整对话示范：`他说：` / `她：` 成对，超过 3 组
const dialogPairs = (persona.match(/^.{0,8}[:：].{2,}$/gm) || []).filter((l) => /^[^#\s].{0,6}[:：]/.test(l)).length
if (dialogPairs > 3) add('A', 'A2', '对话示范', `persona 里有 ${dialogPairs} 行像成对示范`)

// ── A3 情绪台词表：`- 高兴：xxx`
const aposTable = (persona.match(/^\s*[-*]\s*(高兴|难过|生气|害怕|紧张|嫉妒|一般|很|极|略微|非常)\s*[:：]/gm) || [])
if (aposTable.length) add('A', 'A3', '情绪台词表', `命中 ${aposTable.length} 行：${aposTable.slice(0, 4).join(' / ')}`)

// ── A4 章节标题泄漏：标题里的实词在正文中高频复现
const heads = [...persona.matchAll(/^#{2,3}\s*(.+)$/gm)].map((m) => m[1].trim())
const leaked = []
for (const h of heads) {
  const words = (h.match(/[\u4e00-\u9fff]{2,6}/g) || []).filter((w) => !/^(她的|她的声音|她的性子|她怎么|分寸|她是谁)$/.test(w))
  for (const w of words) {
    const n = (persona.match(new RegExp(w, 'g')) || []).length
    if (n >= 4) leaked.push(`${w}（标题「${h}」→ 正文 ${n} 次）`)
  }
}
if (leaked.length) add('A', 'A4', '标题泄漏', leaked.join('；'))

// ── A5 工具名 / 系统标识写进人设
const toolHit = [...(persona + extra).matchAll(/\b[a-z]+_(?:search|operator)\b|mcp__|\[\[AGENT\]\]/g)].map((m) => m[0])
if (toolHit.length) add('A', 'A5', '工具名混入', `persona/extra 出现 ${toolHit.length} 处：${[...new Set(toolHit)].join(' ')}`)

// ── B1 只写「不做什么」
const negs = (persona.match(/[不没别勿莫]\S{0,8}[，。；]/g) || []).length
const total = (persona.match(/[，。；]/g) || []).length || 1
const negRate = negs / total
if (negRate > 0.30) add('B', 'B1', '否定占比过高', `${(negRate * 100).toFixed(1)}%（阈值 30%），${negs}/${total}`)

// ── B2 自相矛盾：句长/话量类关键词两两撞
const PAIRS = [['短', '长'], ['少说', '多说'], ['安静', '起话头'], ['不主动', '主动'], ['一句', '接一句']]
const contra = []
for (const [a, b] of PAIRS) {
  const na = (persona.match(new RegExp(a, 'g')) || []).length
  const nb = (persona.match(new RegExp(b, 'g')) || []).length
  if (na && nb) contra.push(`${a}×${na} vs ${b}×${nb}`)
}
if (contra.length) add('B', 'B2', '可能的矛盾', contra.join('；'))

// ── B3 系统机制写进人设
const META = /(系统会|唤醒提示|提示词|接口|通道|插件|注入|好感度阶段|运行时的|后台)/g
const metaHit = [...persona.matchAll(META)].map((m) => m[0])
if (metaHit.length) add('B', 'B3', '元信息混入', `${metaHit.length} 处：${[...new Set(metaHit)].join(' ')}`)

// ── B4 格式/篇幅指令混在人格里
const fmtHit = [...persona.matchAll(/(不点序号|不分条|Markdown|句末不加句号|字数|一行|两条|每条)/g)].map((m) => m[0])
if (fmtHit.length) add('B', 'B4', '格式指令混在人格', `${fmtHit.length} 处：${[...new Set(fmtHit)].join(' ')}`)

// ── B5 跨文件重复：persona 与 FIXED 的连续 8 字重合
function shingles(s, n = 8) {
  const t = s.replace(/[\s，。！？、；：""''（）()]/g, '')
  const out = new Set()
  for (let i = 0; i + n <= t.length; i++) out.add(t.slice(i, i + n))
  return out
}
const sp = shingles(persona), sf = shingles(fixed)
const dup = [...sp].filter((x) => sf.has(x))
if (dup.length) add('B', 'B5', '跨文件重复', `${dup.length} 处 8 字重合，例：${dup.slice(0, 5).join(' / ')}`)

// ── C1 总量
const c = cn(persona)
if (c > 1500) add('C', 'C1', 'persona 过长', `${c} 汉字（建议 ≤1500）`)

// ── C2 同级重复：同一句出现两次以上
const sents = (persona.match(/[^。\n]{8,}[。]/g) || []).map((s) => s.trim())
const dupSent = sents.filter((s, i) => sents.indexOf(s) !== i)
if (dupSent.length) add('C', 'C2', '同句重复', `${dupSent.length} 句：${dupSent.slice(0, 3).join(' / ')}`)

// ── C3 人称漂移
const you = (persona.match(/你/g) || []).length
const she = (persona.match(/她/g) || []).length
if (you >= 5 && she >= 5) add('C', 'C3', '人称混用', `「你」×${you} 与「她」×${she} 并存，确认是否有意`)

// ── C4 嵌套标题
const nested = (extra.match(/^###\s/gm) || []).length
if (nested) add('C', 'C4', 'extra 里有三级标题', `${nested} 处`)

// ── 统计
const stat = {
  文件: {
    persona: `${cn(persona)} 汉字 / ${persona.split('\n').length} 行`,
    extra: `${cn(extra)} 汉字 / ${extra.split('\n').length} 行`,
    rules: `${cn(rules)} 汉字`,
    fixed: `${cn(fixed)} 汉字`,
    合计永久: `${cn(persona) + cn(fixed)} 汉字`,
  },
  引号: {
    persona总数: (persona.match(/「/g) || []).length,
    疑为台词: lines.length,
    fixed: (fixed.match(/「/g) || []).length,
  },
  否定占比: `${(negRate * 100).toFixed(1)}%`,
  跨文件8字重合: dup.length,
}

const order = { A: 0, B: 1, C: 2 }
HITS.sort((x, y) => order[x.level] - order[y.level] || x.id.localeCompare(y.id))

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ stat, hits: HITS }, null, 2))
} else {
  console.log('╭─ persona-lint ─────────────────────────────')
  for (const [k, v] of Object.entries(stat.文件)) console.log(`│ ${k.padEnd(10)} ${v}`)
  console.log(`│ ${'引号'.padEnd(10)} persona ${stat.引号.persona总数}（疑台词 ${stat.引号.疑为台词}） / fixed ${stat.引号.fixed}`)
  console.log(`│ ${'否定占比'.padEnd(10)} ${stat.否定占比}`)
  console.log(`│ ${'跨文件重合'.padEnd(10)} ${stat.跨文件8字重合} 处`)
  console.log('╰────────────────────────────────────────────')
  if (!HITS.length) {
    console.log('\n✅ A/B/C 全部通过')
  } else {
    console.log('')
    for (const h of HITS) {
      const mark = h.level === 'A' ? '🚨' : h.level === 'B' ? '⚠️ ' : '·  '
      console.log(`${mark} [${h.id}] ${h.name}`)
      console.log(`    ${h.detail}`)
    }
  }
}

process.exit(HITS.some((h) => h.level === 'A') ? 1 : 0)
