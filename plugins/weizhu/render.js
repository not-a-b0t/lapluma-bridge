// 卫戍协议卡片 + 文字简报
//
// 图：用 bridge 已有的 @resvg/resvg-js 渲染 SVG，不引入新依赖。
// 文：同时提供 textBrief/textStats/textRecent/textList —— 图挂了也能发一条完整信息。
//
// 2026-11-20：补齐原插件（Pillow 版）的几块内容 —— 本局盟约、常用盟约、最近对局列表、
// 战绩列表卡、组队战报卡。数据来源仍是森空岛 garrison 接口，不下载图片素材。
// 注意：本文件刻意不使用模板字符串，全部用单引号拼接（便于打包与静态检查）。

const C = {
  bg: '#0b0e0d',
  bg2: '#111614',
  panel: '#141a18',
  border: '#2b3631',
  borderHi: '#5c5238',
  text: '#e8ece9',
  dim: '#8fa09a',
  gold: '#e6d3a3',
  green: '#58c785',
  red: '#e2605a',
  teal: '#60beb2',
}

const MODE = { LOCAL: '教学模式', SINGLE: '单人模拟', MULTI: '协同模拟' }
const DIFF = { TRAINING: '入门协议', FUNNY: '标准模拟', NORMAL: '险境模拟', HARD: '绝境模拟', ABYSS: '终极模拟' }
const RANGE = { FUNNY: '1–4', NORMAL: '5–8', HARD: '9–14', ABYSS: '15–20' }

const FONT = 'Microsoft YaHei, Microsoft YaHei UI, SimHei, sans-serif'

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isWide(ch) {
  const c = ch.codePointAt(0) || 0
  return c > 0x2e80
}

// 粗略字宽：汉字按 1em，西文按 0.55em
function tw(s, size) {
  let w = 0
  for (const ch of String(s == null ? '' : s)) w += (isWide(ch) ? 1 : 0.55) * size
  return w
}

// 按可用宽度截断，超出加省略号
function cut(s, size, maxW) {
  let w = 0
  let out = ''
  for (const ch of String(s == null ? '' : s)) {
    const cw = (isWide(ch) ? 1 : 0.55) * size
    if (w + cw > maxW) return out + '…'
    w += cw
    out += ch
  }
  return out
}

function modeLabel(r) {
  return MODE[r.modeType] || r.modeType || '未知模式'
}

function diffLabel(r, seasonId) {
  const code = r.modeDifficulty || ''
  if (r.modeType === 'SINGLE' && seasonId === 'act3autochess' && RANGE[code]) return '规程等级 ' + RANGE[code]
  return DIFF[code] || code || '未知'
}

function minutes(r) {
  const a = Number(r.gameStartTs || 0)
  const b = Number(r.gameEndTs || 0)
  if (!a || !b || b < a) return 0
  // gameStartTs / gameEndTs 是秒级时间戳（stamp() 里才 *1000 转毫秒）
  return Math.round((b - a) / 60)
}

function durLabel(r) {
  const m = minutes(r)
  if (!m) return ''
  return m >= 60 ? Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分' : m + ' 分'
}

function delta(r) {
  return Number(r.trophyAfter || 0) - Number(r.trophyBefore || 0)
}

function stamp(r) {
  if (!r.gameEndTs) return ''
  return new Date(Number(r.gameEndTs) * 1000)
    .toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .replace(/\//g, '-')
}

function squadOf(r) {
  const arr = r.chessSquad || r.chars || r.charList || []
  const out = []
  for (const q of arr) {
    if (!q || typeof q !== 'object') continue
    const info = q.chessInfo || {}
    const name = info.charName || q.charName || q.name || q.nickName || ''
    if (!name) continue
    const lv = Number(info.charLevel || q.charLevel || q.level || 0)
    const ev = Number(info.evolvePhase || q.evolvePhase || q.evolve || 0)
    const star = Number(info.chessLevel || q.chessLevel || q.tier || q.mergeLevel || q.merge_level || 0)
    const bits = []
    if (lv) bits.push('Lv' + lv)
    if (ev) bits.push('精' + ev)
    if (star) bits.push('★' + star)
    out.push({ name, line: bits.length ? name + ' ' + bits.join(' ') : name })
  }
  return out
}

function bossesOf(r) {
  const arr = Array.isArray(r.acBossInfo) ? r.acBossInfo : []
  return arr.map(function (b) {
    return { id: String(b && (b.bossId != null ? b.bossId : b.id) != null ? (b.bossId != null ? b.bossId : b.id) : ''), killed: !!(b && (b.isKilled != null ? b.isKilled : b.killed)) }
  }).filter(function (b) { return b.id })
}

// ── 资源表（分队 / 盟约名称） ─────────────────────────────────────────
// resource 来自 /api/v1/game/garrison/guide/resource：{ strategies, bonds, versionInfo, ... }
// 拿不到 resource 时退化到 record 自带字段，不抛错。

function stratTable(resource) {
  const m = new Map()
  const list = (resource && resource.strategies) || []
  for (const s of list) {
    if (!s || !s.strategyId) continue
    m.set(String(s.strategyId), { initiator: s.initiatorName || '', name: s.name || '' })
  }
  return m
}

function bondTable(resource) {
  const m = new Map()
  const list = (resource && resource.bonds) || []
  for (const b of list) {
    if (!b || !b.bondId) continue
    m.set(String(b.bondId), b.name || String(b.bondId))
  }
  return m
}

function bandLabel(r, resource) {
  const t = stratTable(resource)
  const id = r && r.bandId != null ? String(r.bandId) : ''
  const hit = id ? t.get(id) : null
  if (hit) return hit.name ? hit.initiator + ' · ' + hit.name : (hit.initiator || id)
  const s = r && r.strategies
  if (Array.isArray(s)) {
    const first = s.find(function (x) { return x && (x.initiatorName || x.name) })
    if (first) return first.initiatorName || first.name
  } else if (s && typeof s === 'object') {
    if (s.initiatorName || s.name) return s.initiatorName || s.name
  }
  return (r && (r.bandName || r.strategyName)) || ''
}

// 本局生效盟约：[{ name, layer }]，按层数降序
function bondsOf(r, resource) {
  const t = bondTable(resource)
  const rows = []
  const list = (r && r.bondInfo) || []
  for (const b of list) {
    if (!b) continue
    if (b.activate === false) continue
    const layer = Number(b.layer || 0)
    if (layer <= 0) continue
    const id = String(b.bondId != null ? b.bondId : (b.id != null ? b.id : ''))
    rows.push({ id, name: t.get(id) || id || '未知盟约', layer })
  }
  return rows.sort(function (a, b) { return b.layer - a.layer })
}

// ── 单局卡 ──────────────────────────────────────────────────────────

export function matchCard(record, options) {
  const opt = options || {}
  const seasonId = opt.seasonId || ''
  const bossName = opt.bossName || function (x) { return String(x) }
  const resource = opt.resource || null
  const player = opt.player || null
  const avatar = opt.avatar || ''

  const win = !!record.completeState
  const d = delta(record)
  const dur = durLabel(record)
  const squad = squadOf(record)
  const bosses = bossesOf(record)
  const killed = bosses.filter(function (b) { return b.killed }).length
  const bonds = bondsOf(record, resource)
  const accent = win ? C.green : C.red

  const W = 760
  const cells = [
    ['击杀', String(record.killCnt == null ? 0 : record.killCnt)],
    ['同步', String(record.syncCnt == null ? 0 : record.syncCnt)],
    ['金币', String(record.coinCost == null ? 0 : record.coinCost)],
    ['回合', String(record.passRound == null ? 0 : record.passRound)],
  ]

  const squadLines = []
  let cur = ''
  for (const s of squad.slice(0, 12)) {
    if ((cur + ' · ' + s.line).length > 42) { if (cur) squadLines.push(cur); cur = s.line }
    else cur = cur ? cur + ' · ' + s.line : s.line
  }
  if (cur) squadLines.push(cur)

  const bossLine = bosses.length
    ? bosses.slice(0, 4).map(function (b) { return bossName(b.id) + (b.killed ? '' : '（未击杀）') }).join(' · ')
    : ''

  const bondLine = bonds.length
    ? bonds.slice(0, 8).map(function (b) { return b.name + ' ' + b.layer + '层' }).join(' · ') + (bonds.length > 8 ? ' 等 ' + bonds.length + ' 个' : '')
    : ''

  const band = bandLabel(record, resource)

  const HOLD = '__H__'

  const parts = []
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + HOLD + '" viewBox="0 0 ' + W + ' ' + HOLD + '">')
  const clip = avatar ? '<clipPath id="avc"><circle cx="' + (W - 60) + '" cy="40" r="24"/></clipPath>' : ''
  parts.push('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + C.bg2 + '"/><stop offset="1" stop-color="' + C.bg + '"/></linearGradient>' + clip + '</defs>')
  parts.push('<rect width="' + W + '" height="' + HOLD + '" fill="url(#g)"/>')
  parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="__H1__" fill="none" stroke="' + C.border + '" stroke-width="1"/>')
  parts.push('<rect x="0" y="0" width="6" height="' + HOLD + '" fill="' + accent + '"/>')

  parts.push('<text x="34" y="52" font-family="' + FONT + '" font-size="30" font-weight="700" fill="' + accent + '">' + (win ? '通关' : '未通关') + '</text>')
  parts.push('<text x="' + (34 + (win ? 78 : 108)) + '" y="52" font-family="' + FONT + '" font-size="19" fill="' + C.dim + '">' + esc(modeLabel(record)) + ' · ' + esc(diffLabel(record, seasonId)) + '</text>')
  const timeStr = stamp(record)
  const timeX = avatar ? W - 100 : W - 34
  if (timeStr) parts.push('<text x="' + timeX + '" y="52" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '" text-anchor="end">' + esc(timeStr) + (dur ? ' · ' + esc(dur) : '') + '</text>')
  if (player && player.nickname) parts.push('<text x="' + (avatar ? W - 96 : W - 34) + '" y="28" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '" text-anchor="end">' + esc(player.nickname) + '</text>')
  if (avatar) {
    parts.push('<circle cx="' + (W - 60) + '" cy="40" r="24" fill="' + C.panel + '" stroke="' + C.borderHi + '" stroke-width="1"/>')
    parts.push('<image x="' + (W - 84) + '" y="16" width="48" height="48" clip-path="url(#avc)" preserveAspectRatio="xMidYMid slice" href="' + avatar + '"/>')
  }

  parts.push('<line x1="34" y1="72" x2="' + (W - 34) + '" y2="72" stroke="' + C.borderHi + '" stroke-width="1"/>')

  const dText = (d >= 0 ? '+' : '') + d
  parts.push('<text x="34" y="118" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">奖杯</text>')
  parts.push('<text x="34" y="160" font-family="' + FONT + '" font-size="36" font-weight="700" fill="' + (d >= 0 ? C.gold : C.red) + '">' + esc(dText) + '</text>')
  parts.push('<text x="' + (34 + Math.max(86, String(dText).length * 25)) + '" y="160" font-family="' + FONT + '" font-size="17" fill="' + C.dim + '">' + esc(record.trophyBefore == null ? 0 : record.trophyBefore) + ' → ' + esc(record.trophyAfter == null ? 0 : record.trophyAfter) + '</text>')

  const gx = 300
  const gw = 118
  for (let i = 0; i < cells.length; i++) {
    const x = gx + i * gw
    parts.push('<text x="' + x + '" y="118" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + cells[i][0] + '</text>')
    parts.push('<text x="' + x + '" y="160" font-family="' + FONT + '" font-size="30" font-weight="700" fill="' + C.text + '">' + esc(cells[i][1]) + '</text>')
  }

  let y = 200
  if (band) {
    parts.push('<rect x="34" y="' + y + '" width="' + (W - 68) + '" height="30" rx="4" fill="' + C.panel + '"/>')
    parts.push('<text x="46" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">分队</text>')
    parts.push('<text x="96" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.gold + '">' + esc(cut(band, 15, W - 156)) + '</text>')
    y += 38
  }

  if (bondLine) {
    parts.push('<rect x="34" y="' + y + '" width="' + (W - 68) + '" height="30" rx="4" fill="' + C.panel + '"/>')
    parts.push('<text x="46" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">盟约</text>')
    parts.push('<text x="96" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.teal + '">' + esc(cut(bondLine, 15, W - 156)) + '</text>')
    y += 40
  }

  if (bossLine) {
    parts.push('<rect x="34" y="' + y + '" width="' + (W - 68) + '" height="30" rx="4" fill="' + C.panel + '"/>')
    parts.push('<text x="46" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">Boss</text>')
    parts.push('<text x="96" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + C.text + '">' + esc(cut(bossLine, 15, W - 240)) + '</text>')
    parts.push('<text x="' + (W - 46) + '" y="' + (y + 21) + '" font-family="' + FONT + '" font-size="15" fill="' + (killed === bosses.length ? C.green : C.gold) + '" text-anchor="end">' + killed + '/' + bosses.length + '</text>')
    y += 42
  }

  if (squadLines.length) {
    parts.push('<text x="34" y="' + (y + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">阵容</text>')
    for (let i = 0; i < squadLines.length; i++) {
      parts.push('<text x="34" y="' + (y + 48 + i * 26) + '" font-family="' + FONT + '" font-size="16" fill="' + C.text + '">' + esc(squadLines[i]) + '</text>')
    }
    y = y + 48 + (squadLines.length - 1) * 26 + 8
  } else {
    y = y + 14
  }

  const H = Math.round(Math.max(214, y + 24))
  parts.push('</svg>')
  return parts.join('').split('__H1__').join(String(H - 1)).split(HOLD).join(String(H))
}

// ── 赛季卡 ──────────────────────────────────────────────────────────

export function seasonCard(records, options) {
  const opt = options || {}
  const nickname = opt.nickname || ''
  const seasonId = opt.seasonId || ''
  const resource = opt.resource || null
  const avatar = opt.avatar || ''

  const n = records.length
  const wins = records.filter(function (r) { return r.completeState }).length
  const rate = n ? Math.round((wins / n) * 100) : 0
  const kills = records.reduce(function (a, r) { return a + Number(r.killCnt || 0) }, 0)
  const trophy = n ? Math.max.apply(null, records.map(function (r) { return Number(r.trophyAfter || 0) }).concat([0])) : 0

  const durs = records.map(function (r) { return minutes(r) }).filter(function (m) { return m > 0 })
  const avgMin = durs.length ? Math.round(durs.reduce(function (a, b) { return a + b }, 0) / durs.length) : 0

  const bandCount = new Map()
  for (const r of records) {
    const name = bandLabel(r, resource)
    if (!name) continue
    bandCount.set(name, (bandCount.get(name) || 0) + 1)
  }
  const topBands = Array.from(bandCount.entries()).sort(function (a, b) { return b[1] - a[1] }).slice(0, 5)

  const bondAgg = new Map()
  for (const r of records) {
    for (const b of bondsOf(r, resource)) {
      const cur = bondAgg.get(b.name) || { cnt: 0, sum: 0 }
      cur.cnt += 1
      cur.sum += b.layer
      bondAgg.set(b.name, cur)
    }
  }
  const topBonds = Array.from(bondAgg.entries())
    .map(function (e) { return { name: e[0], cnt: e[1].cnt, avg: e[1].sum / e[1].cnt } })
    .sort(function (a, b) { return b.cnt - a.cnt || b.avg - a.avg })
    .slice(0, 5)

  const recent = records.slice()
    .sort(function (a, b) { return Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0) })
    .slice(0, 8)

  const W = 760
  const HOLD = '__H__'

  const parts = []
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + HOLD + '" viewBox="0 0 ' + W + ' ' + HOLD + '">')
  const clip = avatar ? '<clipPath id="avs"><circle cx="' + (W - 60) + '" cy="40" r="24"/></clipPath>' : ''
  parts.push('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + C.bg2 + '"/><stop offset="1" stop-color="' + C.bg + '"/></linearGradient>' + clip + '</defs>')
  parts.push('<rect width="' + W + '" height="' + HOLD + '" fill="url(#g)"/>')
  parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="__H1__" fill="none" stroke="' + C.border + '" stroke-width="1"/>')
  parts.push('<rect x="0" y="0" width="6" height="' + HOLD + '" fill="' + C.gold + '"/>')

  parts.push('<text x="34" y="50" font-family="' + FONT + '" font-size="26" font-weight="700" fill="' + C.gold + '">卫戍协议 · 赛季统计</text>')
  if (nickname) parts.push('<text x="' + (avatar ? W - 96 : W - 34) + '" y="50" font-family="' + FONT + '" font-size="16" fill="' + C.dim + '" text-anchor="end">' + esc(nickname) + '</text>')
  if (avatar) {
    parts.push('<circle cx="' + (W - 60) + '" cy="40" r="24" fill="' + C.panel + '" stroke="' + C.borderHi + '" stroke-width="1"/>')
    parts.push('<image x="' + (W - 84) + '" y="16" width="48" height="48" clip-path="url(#avs)" preserveAspectRatio="xMidYMid slice" href="' + avatar + '"/>')
  }
  parts.push('<line x1="34" y1="70" x2="' + (W - 34) + '" y2="70" stroke="' + C.borderHi + '" stroke-width="1"/>')

  const cells = [
    ['总场次', String(n)],
    ['通关', String(wins)],
    ['通过率', rate + '%'],
    ['平均时长', avgMin ? avgMin + ' 分' : '—'],
    ['最高奖杯', String(trophy)],
    ['总击杀', String(kills)],
  ]
  const cw = Math.floor((W - 68) / 3)
  for (let i = 0; i < cells.length; i++) {
    const col = i % 3
    const row = Math.floor(i / 3)
    const x = 34 + col * cw
    const yy = 96 + row * 84
    parts.push('<rect x="' + x + '" y="' + yy + '" width="' + (cw - 12) + '" height="70" rx="6" fill="' + C.panel + '" stroke="' + C.border + '" stroke-width="1"/>')
    parts.push('<text x="' + (x + 18) + '" y="' + (yy + 26) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + cells[i][0] + '</text>')
    parts.push('<text x="' + (x + 18) + '" y="' + (yy + 56) + '" font-family="' + FONT + '" font-size="25" font-weight="700" fill="' + C.text + '">' + esc(cells[i][1]) + '</text>')
  }

  let y = 276

  if (topBands.length) {
    parts.push('<text x="34" y="' + y + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">常用分队</text>')
    y += 24
    for (const e of topBands) {
      const name = e[0]
      const cnt = e[1]
      const w = Math.max(90, Math.round((cnt / Math.max(1, n)) * 380))
      parts.push('<rect x="34" y="' + (y + 2) + '" width="' + w + '" height="24" rx="4" fill="' + C.teal + '" opacity="0.32"/>')
      parts.push('<text x="44" y="' + (y + 18) + '" font-family="' + FONT + '" font-size="14" fill="' + C.text + '">' + esc(cut(name, 14, 300)) + '</text>')
      parts.push('<text x="' + (34 + Math.max(w, 130) + 12) + '" y="' + (y + 18) + '" font-family="' + FONT + '" font-size="13" fill="' + C.dim + '">' + cnt + ' 场</text>')
      y += 32
    }
  }

  if (topBonds.length) {
    y += 18
    parts.push('<text x="34" y="' + y + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">常用盟约</text>')
    y += 24
    for (const b of topBonds) {
      parts.push('<text x="34" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + C.teal + '">' + esc(cut(b.name, 14, 300)) + '</text>')
      parts.push('<text x="330" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="13" fill="' + C.text + '">' + b.cnt + ' 场 · 均 ' + b.avg.toFixed(1) + ' 层</text>')
      y += 28
    }
  }

  if (recent.length) {
    y += 22
    parts.push('<text x="34" y="' + y + '" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">最近对局</text>')
    y += 24
    for (const r of recent) {
      const win = !!r.completeState
      const d = delta(r)
      parts.push('<text x="34" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + (win ? C.green : C.red) + '">' + (win ? '通关' : '失败') + '</text>')
      parts.push('<text x="86" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + esc(stamp(r)) + '</text>')
      parts.push('<text x="216" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + C.text + '">' + esc(cut(modeLabel(r) + ' · ' + diffLabel(r, seasonId), 14, 330)) + '</text>')
      parts.push('<text x="600" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + (d >= 0 ? C.gold : C.red) + '" text-anchor="end">' + (d >= 0 ? '+' : '') + d + '</text>')
      parts.push('<text x="' + (W - 34) + '" y="' + (y + 16) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '" text-anchor="end">杀 ' + (r.killCnt == null ? 0 : r.killCnt) + '</text>')
      y += 28
    }
  }

  const H = Math.round(y + 22)
  parts.push('</svg>')
  return parts.join('').split('__H1__').join(String(H - 1)).split(HOLD).join(String(H))
}

// ── 战绩列表卡（原插件 render_list_card 的等价物） ───────────────────

export function listCard(records, options) {
  const opt = options || {}
  const limit = Math.max(1, Number(opt.limit || 10))
  const nickname = opt.nickname || ''
  const seasonId = opt.seasonId || ''

  const rows = records.slice()
    .sort(function (a, b) { return Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0) })
    .slice(0, limit)
  const wins = rows.filter(function (r) { return r.completeState }).length

  const W = 760
  const headH = 108
  const rowH = 30
  const H = headH + rows.length * rowH + 64

  const parts = []
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">')
  parts.push('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + C.bg2 + '"/><stop offset="1" stop-color="' + C.bg + '"/></linearGradient></defs>')
  parts.push('<rect width="' + W + '" height="' + H + '" fill="url(#g)"/>')
  parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" fill="none" stroke="' + C.border + '" stroke-width="1"/>')
  parts.push('<rect x="0" y="0" width="6" height="' + H + '" fill="' + C.teal + '"/>')

  parts.push('<text x="34" y="48" font-family="' + FONT + '" font-size="24" font-weight="700" fill="' + C.gold + '">卫戍协议 · 最近 ' + rows.length + ' 场</text>')
  if (nickname) parts.push('<text x="' + (W - 34) + '" y="48" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '" text-anchor="end">' + esc(nickname) + '</text>')
  parts.push('<text x="34" y="76" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">通关 ' + wins + ' / ' + rows.length + '（' + (rows.length ? Math.round((wins / rows.length) * 100) : 0) + '%）</text>')
  parts.push('<line x1="34" y1="88" x2="' + (W - 34) + '" y2="88" stroke="' + C.borderHi + '" stroke-width="1"/>')

  const cols = [
    { x: 34, t: '#' },
    { x: 74, t: '时间' },
    { x: 186, t: '结果' },
    { x: 252, t: '模式 · 难度' },
    { x: 470, t: '奖杯' },
    { x: 540, t: '击杀' },
    { x: 604, t: '回合' },
    { x: 668, t: '时长' },
  ]
  let y = headH
  for (const c of cols) parts.push('<text x="' + c.x + '" y="' + y + '" font-family="' + FONT + '" font-size="13" fill="' + C.dim + '">' + c.t + '</text>')
  y += 8
  parts.push('<line x1="34" y1="' + y + '" x2="' + (W - 34) + '" y2="' + y + '" stroke="' + C.border + '" stroke-width="1"/>')
  y += 6

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const win = !!r.completeState
    const d = delta(r)
    const yy = y + i * rowH
    if (i % 2 === 0) parts.push('<rect x="34" y="' + yy + '" width="' + (W - 68) + '" height="' + (rowH - 4) + '" rx="3" fill="' + C.panel + '" opacity="0.6"/>')
    parts.push('<text x="34" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + (i + 1) + '</text>')
    parts.push('<text x="74" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + esc(stamp(r)) + '</text>')
    parts.push('<text x="186" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" font-weight="700" fill="' + (win ? C.green : C.red) + '">' + (win ? '通关' : '失败') + '</text>')
    parts.push('<text x="252" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.text + '">' + esc(cut(modeLabel(r) + ' · ' + diffLabel(r, seasonId), 14, 205)) + '</text>')
    parts.push('<text x="470" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + (d >= 0 ? C.gold : C.red) + '">' + (d >= 0 ? '+' : '') + d + '</text>')
    parts.push('<text x="540" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.text + '">' + (r.killCnt == null ? 0 : r.killCnt) + '</text>')
    parts.push('<text x="604" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.text + '">' + (r.passRound == null ? 0 : r.passRound) + '</text>')
    parts.push('<text x="668" y="' + (yy + 20) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + (minutes(r) ? minutes(r) + '分' : '—') + '</text>')
  }

  y += rows.length * rowH + 8
  parts.push('<line x1="34" y1="' + y + '" x2="' + (W - 34) + '" y2="' + y + '" stroke="' + C.border + '" stroke-width="1"/>')
  parts.push('<text x="34" y="' + (y + 28) + '" font-family="' + FONT + '" font-size="13" fill="' + C.dim + '">看单局详情：卫戍对局 &lt;序号&gt;（1 = 最近一局）</text>')

  parts.push('</svg>')
  return parts.join('')
}

// ── 组队战报卡（同一局多名已绑定玩家合并） ────────────────────────────

export function multiMatchCard(players, options) {
  const opt = options || {}
  const seasonId = opt.seasonId || ''
  const resource = opt.resource || null

  const list = (Array.isArray(players) ? players : []).filter(function (p) { return p && p.record })
  const first = list.length ? list[0].record : {}

  const W = 760
  const blockH = 132
  const H = 112 + Math.max(1, list.length) * blockH + 40

  const parts = []
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">')
  parts.push('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + C.bg2 + '"/><stop offset="1" stop-color="' + C.bg + '"/></linearGradient></defs>')
  parts.push('<rect width="' + W + '" height="' + H + '" fill="url(#g)"/>')
  parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" fill="none" stroke="' + C.border + '" stroke-width="1"/>')
  parts.push('<rect x="0" y="0" width="6" height="' + H + '" fill="' + C.teal + '"/>')

  parts.push('<text x="34" y="50" font-family="' + FONT + '" font-size="26" font-weight="700" fill="' + C.teal + '">卫戍协议 · 组队战报</text>')
  parts.push('<text x="34" y="78" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '">' + esc(modeLabel(first) + ' · ' + diffLabel(first, seasonId) + ' · ' + (stamp(first) || '')) + '</text>')
  parts.push('<text x="' + (W - 34) + '" y="50" font-family="' + FONT + '" font-size="15" fill="' + C.dim + '" text-anchor="end">' + list.length + ' 人同局</text>')
  parts.push('<line x1="34" y1="92" x2="' + (W - 34) + '" y2="92" stroke="' + C.borderHi + '" stroke-width="1"/>')

  let y = 112
  for (const p of list) {
    const r = p.record
    const win = !!r.completeState
    const d = delta(r)
    const bonds = bondsOf(r, resource)
    const squad = squadOf(r)
    const band = bandLabel(r, resource)
    const nick = p.nickname || '博士'

    parts.push('<rect x="34" y="' + y + '" width="' + (W - 68) + '" height="' + (blockH - 14) + '" rx="6" fill="' + C.panel + '" stroke="' + C.border + '" stroke-width="1"/>')
    parts.push('<text x="52" y="' + (y + 30) + '" font-family="' + FONT + '" font-size="19" font-weight="700" fill="' + C.text + '">' + esc(cut(nick, 19, 220)) + '</text>')
    const nx = 52 + Math.min(240, tw(nick, 19) + 14)
    parts.push('<text x="' + nx + '" y="' + (y + 30) + '" font-family="' + FONT + '" font-size="16" font-weight="700" fill="' + (win ? C.green : C.red) + '">' + (win ? '通关' : '未通关') + '</text>')
    parts.push('<text x="' + (W - 52) + '" y="' + (y + 30) + '" font-family="' + FONT + '" font-size="18" font-weight="700" fill="' + (d >= 0 ? C.gold : C.red) + '" text-anchor="end">' + (d >= 0 ? '+' : '') + d + '</text>')

    const meta = [
      '击杀 ' + (r.killCnt == null ? 0 : r.killCnt),
      '同步 ' + (r.syncCnt == null ? 0 : r.syncCnt),
      '回合 ' + (r.passRound == null ? 0 : r.passRound),
      minutes(r) ? minutes(r) + ' 分' : '',
      band ? '分队 ' + band : '',
    ].filter(Boolean).join(' · ')
    parts.push('<text x="52" y="' + (y + 58) + '" font-family="' + FONT + '" font-size="14" fill="' + C.dim + '">' + esc(cut(meta, 14, W - 120)) + '</text>')

    const bondText = bonds.length ? bonds.slice(0, 6).map(function (b) { return b.name + ' ' + b.layer }).join(' · ') : '—'
    parts.push('<text x="52" y="' + (y + 82) + '" font-family="' + FONT + '" font-size="14" fill="' + C.teal + '">' + esc(cut('盟约 ' + bondText, 14, W - 120)) + '</text>')

    const squadText = squad.length ? squad.slice(0, 8).map(function (s) { return s.name }).join('、') + (squad.length > 8 ? ' 等' : '') : '—'
    parts.push('<text x="52" y="' + (y + 104) + '" font-family="' + FONT + '" font-size="13" fill="' + C.dim + '">' + esc(cut('阵容 ' + squadText, 13, W - 120)) + '</text>')

    y += blockH
  }

  parts.push('</svg>')
  return parts.join('')
}

// ── 纯文字简报（图渲染失败或用户要文字时用） ────────────────────────

export function textBrief(r, options) {
  const opt = options || {}
  const seasonId = opt.seasonId || ''
  const bossName = opt.bossName || function (x) { return String(x) }
  const resource = opt.resource || null

  const lines = []
  lines.push('【卫戍战报】' + (r.completeState ? '通关' : '未通关') + ' · ' + modeLabel(r) + ' · ' + diffLabel(r, seasonId))
  const head = [stamp(r), durLabel(r)].filter(Boolean).join(' · ')
  if (head) lines.push(head)
  const band = bandLabel(r, resource)
  if (band) lines.push('分队：' + band)
  const bonds = bondsOf(r, resource)
  if (bonds.length) lines.push('盟约：' + bonds.slice(0, 8).map(function (b) { return b.name + ' ' + b.layer + ' 层' }).join('、'))
  const d = delta(r)
  lines.push('奖杯 ' + (d >= 0 ? '+' : '') + d + '（' + (r.trophyBefore == null ? 0 : r.trophyBefore) + '→' + (r.trophyAfter == null ? 0 : r.trophyAfter) + '） 击杀 ' + (r.killCnt == null ? 0 : r.killCnt) + ' · 同步 ' + (r.syncCnt == null ? 0 : r.syncCnt) + ' · 回合 ' + (r.passRound == null ? 0 : r.passRound))
  const bosses = bossesOf(r)
  if (bosses.length) {
    const killed = bosses.filter(function (b) { return b.killed }).length
    lines.push('Boss ' + killed + '/' + bosses.length + '：' + bosses.slice(0, 5).map(function (b) { return bossName(b.id) + (b.killed ? '' : '（未击杀）') }).join('、'))
  }
  const squad = squadOf(r)
  if (squad.length) lines.push('阵容：' + squad.slice(0, 10).map(function (s) { return s.name }).join('、') + (squad.length > 10 ? ' 等 ' + squad.length + ' 人' : ''))
  return lines.join('\n')
}

export function textStats(records, options) {
  const opt = options || {}
  const nickname = opt.nickname || ''
  const resource = opt.resource || null
  const seasonId = opt.seasonId || ''

  const n = records.length
  const wins = records.filter(function (r) { return r.completeState }).length
  const rate = n ? Math.round((wins / n) * 100) : 0
  const kills = records.reduce(function (a, r) { return a + Number(r.killCnt || 0) }, 0)
  const trophy = n ? Math.max.apply(null, records.map(function (r) { return Number(r.trophyAfter || 0) }).concat([0])) : 0
  const durs = records.map(function (r) { return minutes(r) }).filter(function (m) { return m > 0 })
  const avgMin = durs.length ? Math.round(durs.reduce(function (a, b) { return a + b }, 0) / durs.length) : 0

  const lines = []
  lines.push('【卫戍赛季】' + (nickname || '') + ' ' + n + ' 场 / 通关 ' + wins + '（' + rate + '%）')
  lines.push('最高奖杯 ' + trophy + ' · 总击杀 ' + kills + (avgMin ? ' · 平均 ' + avgMin + ' 分' : ''))

  const bandCount = new Map()
  for (const r of records) {
    const name = bandLabel(r, resource)
    if (!name) continue
    bandCount.set(name, (bandCount.get(name) || 0) + 1)
  }
  const topBands = Array.from(bandCount.entries()).sort(function (a, b) { return b[1] - a[1] }).slice(0, 3)
  if (topBands.length) lines.push('常用分队：' + topBands.map(function (e) { return e[0] + ' ' + e[1] + ' 场' }).join('、'))

  const bondAgg = new Map()
  for (const r of records) {
    for (const b of bondsOf(r, resource)) {
      const cur = bondAgg.get(b.name) || { cnt: 0, sum: 0 }
      cur.cnt += 1
      cur.sum += b.layer
      bondAgg.set(b.name, cur)
    }
  }
  const topBonds = Array.from(bondAgg.entries())
    .map(function (e) { return { name: e[0], cnt: e[1].cnt, avg: e[1].sum / e[1].cnt } })
    .sort(function (a, b) { return b.cnt - a.cnt || b.avg - a.avg })
    .slice(0, 3)
  if (topBonds.length) lines.push('常用盟约：' + topBonds.map(function (b) { return b.name + ' ' + b.cnt + ' 场(均' + b.avg.toFixed(1) + ' 层)' }).join('、'))

  const recent = records.slice().sort(function (a, b) { return Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0) }).slice(0, 5)
  if (recent.length) {
    lines.push('最近对局：')
    for (const r of recent) {
      const d = delta(r)
      lines.push('· ' + stamp(r) + ' ' + (r.completeState ? '通关' : '失败') + ' ' + modeLabel(r) + ' · ' + diffLabel(r, seasonId) + ' · ' + (d >= 0 ? '+' : '') + d + ' · 杀 ' + (r.killCnt == null ? 0 : r.killCnt))
    }
  }
  return lines.join('\n')
}

export function textRecent(records, options) {
  const opt = options || {}
  const limit = Math.max(1, Number(opt.limit || 5))
  const seasonId = opt.seasonId || ''
  const nickname = opt.nickname || ''

  const sorted = records.slice().sort(function (a, b) { return Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0) }).slice(0, limit)
  const wins = sorted.filter(function (r) { return r.completeState }).length
  const lines = ['【卫戍最近 ' + sorted.length + ' 场】' + (nickname ? ' ' + nickname : '') + (sorted.length ? ' 通关 ' + wins + '/' + sorted.length : '')]
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]
    const d = delta(r)
    lines.push((i + 1) + '. ' + stamp(r) + ' ' + (r.completeState ? '通关' : '失败') + ' ' + modeLabel(r) + ' · ' + diffLabel(r, seasonId) + ' · ' + (d >= 0 ? '+' : '') + d + ' · 杀 ' + (r.killCnt == null ? 0 : r.killCnt))
  }
  return lines.join('\n')
}

// 纯文字版战绩列表（= textRecent，保留别名便于调用）
export function textList(records, options) {
  return textRecent(records, options)
}
