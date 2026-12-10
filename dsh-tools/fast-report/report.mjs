// 快速通道体检报告：统计 fast-usage.jsonl，私聊发给主人。
// 用法：node report.mjs [48 | today]   默认 48 小时；today = 从今天 0 点算起
import fs from 'node:fs'
import path from 'node:path'

const ROOT = 'C:/qq-bridge'
const USAGE = path.join(ROOT, 'state', 'fast-usage.jsonl')
const CFG = path.join(ROOT, 'config.json')

const ARG = String(process.argv[2] || '48').trim().toLowerCase()
let since = 0
let label = ''
if (ARG === 'today') {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  since = d.getTime()
  label = '今天（0 点起）'
} else {
  const hours = Math.max(1, Number(ARG) || 48)
  since = Date.now() - hours * 3600_000
  label = `近 ${hours} 小时`
}

function loadCfg() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8').replace(/^\uFEFF/, '')) } catch { return {} }
}

const cfg = loadCfg()
const snow = cfg.snowluma || {}
const base = String(snow.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '')
const token = String(snow.accessToken || '')
const owner = String(cfg.ownerQQ || '').trim()

const rows = []
try {
  for (const line of fs.readFileSync(USAGE, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line)
      if (Number(o.ts) >= since) rows.push(o)
    } catch {}
  }
} catch {}

if (!rows.length) {
  const msg = `📊 快速通道体检（${label}）\n还没有调用记录。`
  console.log(msg)
  if (owner) {
    try {
      await fetch(`${base}/send_private_msg`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ user_id: Number(owner), message: [{ type: 'text', data: { text: msg } }] }),
        signal: AbortSignal.timeout(20000),
      })
    } catch {}
  }
  process.exit(0)
}

const ok = rows.filter((r) => r.status === 200)
const auth = rows.filter((r) => r.status === 401)
const other = rows.filter((r) => r.status !== 200 && r.status !== 401)
const ms = ok.map((r) => Number(r.ms) || 0).sort((a, b) => a - b)
const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0
const avg = ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : 0
const tokens = rows.reduce((a, r) => a + (Number(r.total) || 0), 0)
const byModel = {}
for (const r of rows) byModel[r.model || '?'] = (byModel[r.model || '?'] || 0) + 1
const byScope = {}
for (const r of rows) byScope[r.scope || '?'] = (byScope[r.scope || '?'] || 0) + 1

const rate = (ok.length / rows.length * 100).toFixed(1)
const t = (x) => (x / 1000).toFixed(1) + 's'

// 按线路拆开：新旧混算会被历史 401 拖低，看不出修复效果
function lineStat(list) {
  if (!list.length) return null
  const good = list.filter((r) => r.status === 200)
  const lat = good.map((r) => Number(r.ms) || 0)
  const mean = lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0
  return { n: list.length, ok: good.length, rate: (good.length / list.length * 100).toFixed(1), mean }
}
const newLine = lineStat(rows.filter((r) => r.model === 'deepseek-v4.1-flash'))
const oldLine = lineStat(rows.filter((r) => r.model !== 'deepseek-v4.1-flash'))
const authHours = [...new Set(auth.map((r) => new Date(Number(r.ts)).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false })))]

const lines = [
  `📊 快速通道体检（${label}）`,
  `调用 ${rows.length} 次｜成功 ${ok.length}｜401 ${auth.length}｜其他 ${other.length}`,
  `整体成功率 ${rate}%`,
  ok.length ? `延迟 平均 ${t(avg)}｜P50 ${t(pct(ms, 0.5))}｜P90 ${t(pct(ms, 0.9))}｜最慢 ${t(ms[ms.length - 1])}` : '延迟 无成功样本',
]
if (newLine) lines.push(`▸ 新线路 ssll/v4.1：${newLine.n} 次，成功率 ${newLine.rate}%，平均 ${t(newLine.mean)}`)
if (oldLine) lines.push(`▸ 旧线路 flash：${oldLine.n} 次，成功率 ${oldLine.rate}%，平均 ${t(oldLine.mean)}`)
if (authHours.length) lines.push(`401 出现于：${authHours.slice(0, 5).join('、')}${authHours.length > 5 ? ' 等' : ''}`)
lines.push(`token ${tokens.toLocaleString()}｜用途 ${Object.entries(byScope).map(([k, v]) => k + '×' + v).join('、')}`)
const text = lines.join('\n')
console.log(text)

if (!owner) { console.log('没有 ownerQQ，跳过发送'); process.exit(0) }
// 防重复发送：6 小时内只发一次（任务重试、手动补跑都不会刷屏）
const SENT_FILE = path.join(ROOT, 'state', 'fast-report-sent.json')
try {
  const last = Number(JSON.parse(fs.readFileSync(SENT_FILE, 'utf8')).at) || 0
  if (Date.now() - last < 6 * 3600_000) {
    console.log('6 小时内已发过一份（' + new Date(last).toLocaleString('zh-CN', { hour12: false }) + '），本次只输出不发送')
    process.exit(0)
  }
} catch {}
try {
  const res = await fetch(`${base}/send_private_msg`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ user_id: Number(owner), message: [{ type: 'text', data: { text } }] }),
    signal: AbortSignal.timeout(20000),
  })
  const j = await res.json().catch(() => ({}))
  console.log('发送结果: HTTP ' + res.status + ' retcode=' + (j?.retcode ?? '?'))
  if (res.ok && j?.retcode === 0) {
    try { fs.writeFileSync(SENT_FILE, JSON.stringify({ at: Date.now() }), 'utf8') } catch {}
    try { fs.appendFileSync('C:/dl/fast-report.log', `${new Date().toISOString()} sent\n`) } catch {}
  }
} catch (e) {
  console.log('发送失败: ' + (e?.message ?? e))
}
