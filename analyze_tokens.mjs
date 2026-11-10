// 分析羽毛笔的 token 用量：state/token-usage.jsonl
// 用法：node analyze_tokens.mjs
import fs from 'node:fs';
import { DEFAULT_PRICE_TABLE, isPeakAt } from './src/model-prices.js';

const FILE = 'C:/qq-bridge/state/token-usage.jsonl';
const B = () => ({ cacheMiss: 0, cacheHit: 0, cacheWrite: 0, output: 0, reasoning: 0 });
const add = (a, b) => { for (const k of Object.keys(a)) a[k] += b[k] || 0; return a; };
const total = (b) => b.cacheMiss + b.cacheHit + b.cacheWrite + b.output;

const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const turns = new Map(); // sid|turn|step|retry -> row（后到覆盖）
const bases = new Map();  // sid -> row
for (const r of rows) {
  if (r.k === 'turn') turns.set(`${r.sid}|${r.turn}|${r.step}|${r.retry}`, r);
  else if (r.k === 'base') bases.set(r.sid, r);
}

const day = (t) => {
  const d = new Date(t + 8 * 3600e3);
  return d.toISOString().slice(0, 10);
};
function rate(model) {
  const m = DEFAULT_PRICE_TABLE.models[model] || DEFAULT_PRICE_TABLE.models['deepseek-flash'];
  return m.off;
}
function costOf(b, model, t) {
  const r = rate(model);
  const peak = typeof isPeakAt === 'function' ? isPeakAt(new Date(t)) : false;
  const mult = peak ? (DEFAULT_PRICE_TABLE.peakMultiplier || 2) : 1;
  return ((b.cacheHit * r.cacheHit + b.cacheMiss * r.cacheMiss + b.cacheWrite * r.cacheWrite + b.output * r.output) / 1e6) * mult;
}

const agg = {
  all: B(), cost: 0, turns: 0,
  byDay: new Map(), byKey: new Map(), byModel: new Map()
};
for (const r of turns.values()) {
  const b = r.b || {};
  add(agg.all, b);
  agg.turns += 1;
  agg.cost += costOf(b, r.model, r.t);

  const d = day(r.t);
  if (!agg.byDay.has(d)) agg.byDay.set(d, { b: B(), cost: 0, turns: 0 });
  const de = agg.byDay.get(d); add(de.b, b); de.cost += costOf(b, r.model, r.t); de.turns += 1;

  const k = r.key || '(unknown)';
  if (!agg.byKey.has(k)) agg.byKey.set(k, { b: B(), cost: 0, turns: 0, models: new Set() });
  const ke = agg.byKey.get(k); add(ke.b, b); ke.cost += costOf(b, r.model, r.t); ke.turns += 1; ke.models.add(`${r.provider}/${r.model}`);

  const mk = `${r.provider}/${r.model}`;
  if (!agg.byModel.has(mk)) agg.byModel.set(mk, { b: B(), cost: 0, turns: 0 });
  const me = agg.byModel.get(mk); add(me.b, b); me.cost += costOf(b, r.model, r.t); me.turns += 1;
}

const n = (x) => x.toLocaleString('en-US');
const pct = (x) => (x * 100).toFixed(1) + '%';
const money = (x) => '¥' + x.toFixed(2);
const fmtB = (b) => `in ${n(b.cacheMiss + b.cacheWrite)} / cacheRead ${n(b.cacheHit)} / out ${n(b.output)} / reason ${n(b.reasoning)}`;

console.log('== 总览 ==');
console.log('采样回合数', n(agg.turns), '（已按 turn/step/retry 去重）');
console.log('总 token', n(total(agg.all)));
console.log('  ' + fmtB(agg.all));
console.log('缓存命中率', pct(agg.all.cacheHit / Math.max(1, agg.all.cacheHit + agg.all.cacheMiss)));
console.log('估算花费', money(agg.cost), '（DeepSeek 官方价，peak 时段×2）');
console.log('平均每回合', n(Math.round(total(agg.all) / Math.max(1, agg.turns))), 'token');

console.log('\n== 按天 ==');
const days = [...agg.byDay.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
for (const [d, e] of days) {
  console.log(`${d}  turns=${String(e.turns).padStart(4)}  tokens=${n(total(e.b)).padStart(9)}  in=${n(e.b.cacheMiss + e.b.cacheWrite).padStart(8)}  cacheRead=${n(e.b.cacheHit).padStart(8)}  out=${n(e.b.output).padStart(7)}  ${money(e.cost)}`);
}

console.log('\n== 按会话（token 从多到少）==');
const keys = [...agg.byKey.entries()].sort((a, b) => total(b[1].b) - total(a[1].b));
for (const [k, e] of keys) {
  console.log(`${k.padEnd(22)} tokens=${n(total(e.b)).padStart(9)}  turns=${String(e.turns).padStart(4)}  out=${n(e.b.output).padStart(7)}  ${money(e.cost).padStart(8)}  ${[...e.models].join(',')}`);
}

console.log('\n== 按模型 ==');
for (const [m, e] of [...agg.byModel.entries()].sort((a, b) => total(b[1].b) - total(a[1].b))) {
  console.log(`${m.padEnd(34)} tokens=${n(total(e.b)).padStart(9)}  turns=${String(e.turns).padStart(4)}  ${money(e.cost)}`);
}

console.log('\n== 基线条目 ==');
console.log('base rows', bases.size, '（历史累计，仅参考）');
let baseSum = B();
for (const r of bases.values()) add(baseSum, r.b || {});
console.log('base token 合计', n(total(baseSum)));
