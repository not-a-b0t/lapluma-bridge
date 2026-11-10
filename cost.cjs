// 用桥接自己的价目表算真实花费（今天/昨天/前天），并估算「上下文封顶」后的花费。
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

function costOf(b, model, t) {
  try {
    const p = priceUsage(b, { model, at: t, table })
    return { total: p.cost.total, rates: p.rates }
  } catch (e) {
    return { total: 0, rates: null, err: e.message }
  }
}

const days = ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']
const out = {}
for (const d of days) {
  const rs = rows.filter((r) => r.k === 'turn' && r.t && day(r.t) === d)
  let cost = 0, calls = 0, input = 0, output = 0, miss = 0, hit = 0
  let cappedCost = 0
  for (const r of rs) {
    const b = r.b || {}
    const m = r.model || 'unknown'
    const c = costOf(b, m, r.t)
    cost += c.total
    calls += 1
    hit += b.cacheHit || 0; miss += b.cacheMiss || 0; output += b.output || 0
    input += (b.cacheHit || 0) + (b.cacheMiss || 0) + (b.cacheWrite || 0)
    // 假设每次调用输入封顶 60k：按当前命中比例等比压缩
    const totalIn = (b.cacheHit || 0) + (b.cacheMiss || 0)
    const cap = 60000
    if (totalIn > cap) {
      const ratio = cap / totalIn
      const nb = { ...b, cacheHit: Math.round((b.cacheHit || 0) * ratio), cacheMiss: Math.round((b.cacheMiss || 0) * ratio) }
      cappedCost += costOf(nb, m, r.t).total
    } else {
      cappedCost += c.total
    }
  }
  out[d] = { calls, input, hit, miss, output, cost: +cost.toFixed(2), cappedCost: +cappedCost.toFixed(2) }
}
console.log(JSON.stringify(out, null, 2))
// 单价表样例
console.log('rates sample:', JSON.stringify(priceUsage({ cacheHit: 1000000, cacheMiss: 1000000, output: 1000000 }, { model: 'deepseek-v4.1-flash', at: Date.now(), table })))
