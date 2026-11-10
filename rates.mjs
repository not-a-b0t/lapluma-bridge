import { priceUsage, resolvePriceTable } from 'file:///C:/qq-bridge/src/model-prices.js'
import fs from 'node:fs'
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json','utf8'))
const table = resolvePriceTable(cfg.pricing)
const atPeak = new Date('2026-11-02T15:00:00+08:00').getTime()
const atOff = new Date('2026-11-02T03:00:00+08:00').getTime()
for (const model of ['deepseek-v4.1-flash','deepseek-flash']) {
  for (const [label, at] of [['peak', atPeak], ['off', atOff]]) {
    try {
      const p = priceUsage({ cacheHit: 1000000, cacheMiss: 1000000, cacheWrite: 0, output: 1000000 }, { model, at, table })
      console.log(model, label, JSON.stringify(p.rates), 'total', p.cost.total)
    } catch (e) { console.log(model, label, 'ERR', e.message) }
  }
}
