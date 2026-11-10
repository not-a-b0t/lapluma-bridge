import fs from 'node:fs';
import { DEFAULT_PRICE_TABLE, isPeakAt } from './src/model-prices.js';

const FILE = 'C:/qq-bridge/state/token-usage.jsonl';
const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const turns = new Map();
for (const r of rows) if (r.k === 'turn') turns.set(`${r.sid}|${r.turn}|${r.step}|${r.retry}`, r);

const RELAY = new Set(['ymb', 'mrfz', 'xiaomi']);
const isRelay = (r) => RELAY.has(String(r.provider || '')) || String(r.model || '').startsWith('mimo');
const rateOf = (m) => { const e = DEFAULT_PRICE_TABLE.models[m] || DEFAULT_PRICE_TABLE.models['deepseek-flash']; return e.off || e; };
const dayOf = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);

const perDay = new Map();
const perKey = new Map();
const perModel = new Map();
let totTokens = 0, totCost = 0, totTurns = 0;
let hit = 0, miss = 0, out = 0, cw = 0;

for (const r of turns.values()) {
  const b = r.b || {};
  const tokens = (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0) + (b.output || 0);
  const rate = rateOf(r.model);
  const peak = isRelay(r) ? 1 : (isPeakAt(new Date(r.t)) ? (DEFAULT_PRICE_TABLE.peakMultiplier || 2) : 1);
  const half = isRelay(r) ? 0.5 : 1;
  const cost = ((b.cacheHit || 0) * rate.cacheHit + (b.cacheMiss || 0) * rate.cacheMiss + (b.cacheWrite || 0) * rate.cacheWrite + (b.output || 0) * rate.output) / 1e6 * peak * half;
  const d = dayOf(r.t);
  const pd = perDay.get(d) || { tokens: 0, cost: 0, turns: 0 }; pd.tokens += tokens; pd.cost += cost; pd.turns += 1; perDay.set(d, pd);
  const pk = perKey.get(r.key) || { tokens: 0, cost: 0, turns: 0 }; pk.tokens += tokens; pk.cost += cost; pk.turns += 1; perKey.set(r.key, pk);
  const pm = perModel.get(`${r.provider || '?'}/${r.model || '?'}`) || { tokens: 0, cost: 0, turns: 0 }; pm.tokens += tokens; pm.cost += cost; pm.turns += 1; perModel.set(`${r.provider || '?'}/${r.model || '?'}`, pm);
  totTokens += tokens; totCost += cost; totTurns += 1;
  hit += b.cacheHit || 0; miss += b.cacheMiss || 0; out += b.output || 0; cw += b.cacheWrite || 0;
}

const days = [...perDay.entries()].sort();
console.log('== 按天（88api 半价 / 官方全价）==');
for (const [d, v] of days.slice(-8)) console.log(d, 'tokens=' + (v.tokens / 1e6).toFixed(1) + 'M', 'turns=' + v.turns, '¥' + v.cost.toFixed(2));
const last3 = days.filter(([d]) => d !== days[days.length - 1][0]).slice(-3);
const avgT = last3.reduce((s, [, v]) => s + v.tokens, 0) / last3.length;
const avgC = last3.reduce((s, [, v]) => s + v.cost, 0) / last3.length;
console.log('\n近 3 完整日平均: ' + (avgT / 1e6).toFixed(1) + 'M tokens/天, ¥' + avgC.toFixed(2) + '/天, 月 ≈ ¥' + (avgC * 30).toFixed(0));

console.log('\n== 按会话 ==');
for (const [k, v] of [...perKey.entries()].sort((a, b) => b[1].cost - a[1].cost).slice(0, 10)) {
  console.log(k, 'tokens=' + (v.tokens / 1e6).toFixed(1) + 'M', 'turns=' + v.turns, '¥' + v.cost.toFixed(2));
}
console.log('\n== 按线路 ==');
for (const [k, v] of [...perModel.entries()].sort((a, b) => b[1].cost - a[1].cost)) {
  console.log(k, 'tokens=' + (v.tokens / 1e6).toFixed(1) + 'M', 'turns=' + v.turns, '¥' + v.cost.toFixed(2));
}
console.log('\n== 汇总 ==');
console.log('总 token', (totTokens / 1e9).toFixed(2), 'B; 缓存命中率', (hit / (hit + miss + cw) * 100).toFixed(1) + '%', '; 平均每回合', Math.round(totTokens / totTurns), 'tokens');
console.log('总费用（半价口径）¥' + totCost.toFixed(2));
