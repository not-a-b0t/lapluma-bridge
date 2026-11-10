// 估算：官方 deepseek 按价目表；ymb/mrfz/xiaomi 按官方价 50%
import fs from 'node:fs';
import { DEFAULT_PRICE_TABLE, isPeakAt } from './src/model-prices.js';

const FILE = 'C:/qq-bridge/state/token-usage.jsonl';
const RELAY = new Set(['ymb', 'mrfz']);
const isRelay = (r) => RELAY.has(String(r.provider || '')) || String(r.model || '').startsWith('mimo');
const official = (model) => DEFAULT_PRICE_TABLE.models[model] || DEFAULT_PRICE_TABLE.models['deepseek-flash'];

const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const turns = new Map();
for (const r of rows) if (r.k === 'turn') turns.set(`${r.sid}|${r.turn}|${r.step}|${r.retry}`, r);

const dayOf = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const perDay = new Map();
const perModel = new Map();
let totalCost = 0;
let totalTokens = 0;

for (const r of turns.values()) {
  const b = r.b || {};
  const tokens = (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0) + (b.output || 0);
  const entry = official(r.model);
  const rate = entry.off || entry;
  const peakMult = isRelay(r) ? 1 : (isPeakAt(new Date(r.t)) ? (DEFAULT_PRICE_TABLE.peakMultiplier || 2) : 1);
  const relayMult = isRelay(r) ? 0.5 : 1;
  const cost = ((b.cacheHit || 0) * rate.cacheHit + (b.cacheMiss || 0) * rate.cacheMiss + (b.cacheWrite || 0) * rate.cacheWrite + (b.output || 0) * rate.output) / 1e6 * peakMult * relayMult;

  const day = dayOf(r.t);
  const d = perDay.get(day) || { tokens: 0, cost: 0, turns: 0 };
  d.tokens += tokens; d.cost += cost; d.turns += 1;
  perDay.set(day, d);

  const mk = `${r.provider || '?'}/${r.model || '?'}`;
  const m = perModel.get(mk) || { tokens: 0, cost: 0 };
  m.tokens += tokens; m.cost += cost;
  perModel.set(mk, m);

  totalCost += cost; totalTokens += tokens;
}

const days = [...perDay.entries()].sort();
console.log('== 按天（官方价 / 中转半价） ==');
for (const [d, v] of days.slice(-8)) {
  console.log(d, 'tokens=' + (v.tokens / 1e6).toFixed(1) + 'M', 'turns=' + v.turns, '¥' + v.cost.toFixed(2));
}
const last3 = days.filter(([d]) => d !== days[days.length - 1][0]).slice(-3);
const avgTok = last3.reduce((s, [, v]) => s + v.tokens, 0) / last3.length;
const avgCost = last3.reduce((s, [, v]) => s + v.cost, 0) / last3.length;
console.log('\n最近 3 个完整日平均: tokens=' + (avgTok / 1e6).toFixed(1) + 'M/天, ¥' + avgCost.toFixed(2) + '/天');
console.log('月投影: tokens=' + (avgTok * 30 / 1e9).toFixed(2) + 'B, ¥' + (avgCost * 30).toFixed(0));

console.log('\n== 按线路 ==');
for (const [k, v] of [...perModel.entries()].sort((a, b) => b[1].cost - a[1].cost)) {
  console.log(k, 'tokens=' + (v.tokens / 1e6).toFixed(1) + 'M', '¥' + v.cost.toFixed(2));
}
console.log('\n总计 tokens=' + (totalTokens / 1e9).toFixed(2) + 'B, ¥' + totalCost.toFixed(2));
