import fs from 'node:fs'
import { priceUsage, resolvePriceTable } from 'file:///C:/qq-bridge/src/model-prices.js'

const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json', 'utf8'))
const table = resolvePriceTable(cfg.pricing)
const rows = []
for (const line of fs.readFileSync('C:/qq-bridge/state/token-usage.jsonl', 'utf8').split('\n')) {
  if (!line.trim()) continue
  try { rows.push(JSON.parse(line)) } catch {}
}
const tz = 8 * 3600 * 1000
const day = (t) => new Date(t + tz).toISOString().slice(0, 10)
const hour = (t) => new Date(t + tz).toISOString().slice(11, 13)

function cost(b, model, t) {
  try { return priceUsage(b, { model, at: t, table }) } catch { return { cost: { total: 0 }, rates: { tier: '?' } } }
}
function costAtCap(r, cap) {
  const b = r.b || {}
  const totalIn = (b.cacheHit || 0) + (b.cacheMiss || 0)
  if (totalIn <= cap) return cost(b, r.model, r.t).cost.total
  const ratio = cap / totalIn
  return cost({ ...b, cacheHit: Math.round((b.cacheHit || 0) * ratio), cacheMiss: Math.round((b.cacheMiss || 0) * ratio) }, r.model, r.t).cost.total
}

const days = ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']
console.log('=== 每天：实际 / 封顶 60k / 50k / 40k ===')
for (const d of days) {
  const rs = rows.filter((r) => r.k === 'turn' && r.t && day(r.t) === d)
  let c = 0, c60 = 0, c50 = 0, c40 = 0, peak = 0, off = 0
  for (const r of rs) {
    const p = cost(r.b || {}, r.model, r.t)
    c += p.cost.total
    if (p.rates?.tier === 'peak') peak += p.cost.total; else off += p.cost.total
    c60 += costAtCap(r, 60000)
    c50 += costAtCap(r, 50000)
    c40 += costAtCap(r, 40000)
  }
  console.log(`${d}  calls=${rs.length}  actual=¥${c.toFixed(2)}  peak=¥${peak.toFixed(2)} off=¥${off.toFixed(2)}  cap60=¥${c60.toFixed(2)} (${(100 - c60 / Math.max(c, 0.01) * 100).toFixed(0)}%)  cap50=¥${c50.toFixed(2)}  cap40=¥${c40.toFixed(2)}`)
}

console.log('\n=== 今天按小时 ===')
const today = rows.filter((r) => r.k === 'turn' && r.t && day(r.t) === '2026-11-02')
const byh = new Map()
for (const r of today) {
  const h = hour(r.t)
  const cur = byh.get(h) || { c: 0, calls: 0 }
  cur.c += cost(r.b || {}, r.model, r.t).cost.total
  cur.calls += 1
  byh.set(h, cur)
}
for (const h of [...byh.keys()].sort()) console.log(`  ${h}:00  calls=${byh.get(h).calls}  ¥${byh.get(h).c.toFixed(2)}`)

console.log('\n=== 今天按会话 ===')
const byk = new Map()
for (const r of today) {
  const k = r.key || '?'
  const cur = byk.get(k) || { c: 0, calls: 0, input: 0 }
  cur.c += cost(r.b || {}, r.model, r.t).cost.total
  cur.calls += 1
  cur.input += (r.b?.cacheHit || 0) + (r.b?.cacheMiss || 0)
  byk.set(k, cur)
}
for (const [k, v] of [...byk.entries()].sort((a, b) => b[1].c - a[1].c)) {
  console.log(`  ${k.padEnd(22)} calls=${String(v.calls).padStart(3)}  ¥${v.c.toFixed(2).padStart(6)}  avg_in=${Math.round(v.input / v.calls).toLocaleString()}`)
}
