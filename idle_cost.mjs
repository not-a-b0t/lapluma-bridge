import fs from 'node:fs';
import { DEFAULT_PRICE_TABLE, isPeakAt } from './src/model-prices.js';

const FILE = 'C:/qq-bridge/state/token-usage.jsonl';
const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const turns = new Map();
for (const r of rows) if (r.k === 'turn') turns.set(`${r.sid}|${r.turn}|${r.step}|${r.retry}`, r);

const RELAY = new Set(['ymb', 'mrfz']);
const isRelay = (r) => RELAY.has(String(r.provider || '')) || String(r.model || '').startsWith('mimo');
const rateOf = (model) => { const e = DEFAULT_PRICE_TABLE.models[model] || DEFAULT_PRICE_TABLE.models['deepseek-flash']; return e.off || e; };

const byHour = new Map(); // 'HH' -> {tokens, cost, turns}
const now = Date.now();
const since = now - 3 * 24 * 3600e3;
for (const r of turns.values()) {
  if (r.t < since) continue;
  const d = new Date(r.t + 8 * 3600e3);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const b = r.b || {};
  const tokens = (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0) + (b.output || 0);
  const rate = rateOf(r.model);
  const mult = (isRelay(r) ? 1 : (isPeakAt(new Date(r.t)) ? (DEFAULT_PRICE_TABLE.peakMultiplier || 2) : 1)) * (isRelay(r) ? 0.5 : 1);
  const cost = ((b.cacheHit || 0) * rate.cacheHit + (b.cacheMiss || 0) * rate.cacheMiss + (b.cacheWrite || 0) * rate.cacheWrite + (b.output || 0) * rate.output) / 1e6 * mult;
  const agg = byHour.get(hh) || { tokens: 0, cost: 0, turns: 0 };
  agg.tokens += tokens; agg.cost += cost; agg.turns += 1;
  byHour.set(hh, agg);
}
console.log('== 近 3 天按小时（北京时间）==');
for (let h = 0; h < 24; h += 1) {
  const hh = String(h).padStart(2, '0');
  const a = byHour.get(hh) || { tokens: 0, cost: 0, turns: 0 };
  console.log(hh, 'tokens=' + (a.tokens / 3 / 1e6).toFixed(1) + 'M/天', '¥' + (a.cost / 3).toFixed(2) + '/天', 'turns=' + Math.round(a.turns / 3));
}
