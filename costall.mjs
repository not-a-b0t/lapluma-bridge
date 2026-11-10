import { priceUsage, resolvePriceTable } from 'file:///C:/qq-bridge/src/model-prices.js'
import fs from 'node:fs'
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json','utf8'))
const table = resolvePriceTable(cfg.pricing)
const rows=[]
for (const line of fs.readFileSync('C:/qq-bridge/state/token-usage.jsonl','utf8').split('\n')) { if(!line.trim())continue; try{rows.push(JSON.parse(line))}catch{} }
const tz=8*3600*1000
const day=(t)=>new Date(t+tz).toISOString().slice(0,10)
const agg=new Map()
for (const r of rows) {
  if (r.k!=='turn'||!r.t) continue
  const d=day(r.t); const cur=agg.get(d)||{calls:0,cost:0,hit:0,miss:0,out:0,peak:0,off:0}
  let p; try{p=priceUsage(r.b||{},{model:r.model,at:r.t,table})}catch{p={cost:{total:0},rates:{tier:'?'}}}
  cur.calls++; cur.cost+=p.cost.total
  cur.hit+=(r.b?.cacheHit||0); cur.miss+=(r.b?.cacheMiss||0); cur.out+=(r.b?.output||0)
  if (p.rates?.tier==='peak') cur.peak+=p.cost.total; else cur.off+=p.cost.total
  agg.set(d,cur)
}
for (const d of [...agg.keys()].sort().slice(-8)) {
  const c=agg.get(d)
  const hitCost=c.hit*0.04/1e6, missCost=c.miss*2/1e6, outCost=c.out*8/1e6
  console.log(d,'calls='+c.calls,'cost=¥'+c.cost.toFixed(2),'peak=¥'+c.peak.toFixed(2),'off=¥'+c.off.toFixed(2),'| hit=¥'+hitCost.toFixed(2),'miss=¥'+missCost.toFixed(2),'out=¥'+outCost.toFixed(2))
}
