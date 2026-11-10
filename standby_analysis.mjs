import fs from 'node:fs';

const log = fs.readFileSync('C:/qq-bridge/state/bridge.log', 'utf8').split(/\r?\n/);
const now = Date.now();
const dayAgo = now - 24 * 3600 * 1000;

// 1) 最近 24h 唤醒原因统计
const reasons = new Map();
let wakes = 0;
for (const line of log) {
  const m = /^(\d{2}):(\d{2}):(\d{2}) \[bridge\] \[reserved2\] 唤醒 .*?（([^）]+)）/.exec(line);
  if (!m) continue;
  const hh = Number(m[1]), mm = Number(m[2]), ss = Number(m[3]);
  const d = new Date(); d.setHours(hh, mm, ss, 0);
  let t = d.getTime();
  if (t > now) t -= 86400000;
  if (t < dayAgo) continue;
  const base = String(m[4]).split('@')[0].split(':')[0];
  reasons.set(base, (reasons.get(base) || 0) + 1);
  wakes += 1;
}
console.log('最近 24h 唤醒次数:', wakes);
for (const [k, v] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) console.log('  ' + k + ':', v);

// 2) 账本：最近 24h 的 token / 成本
const rows = fs.readFileSync('C:/qq-bridge/state/token-usage.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const turns = new Map();
for (const r of rows) if (r.k === 'turn') turns.set(`${r.sid}|${r.turn}|${r.step}|${r.retry}`, r);

const RELAY = new Set(['ymb', 'mrfz', 'xiaomi']);
const price = (m) => ({ hit: 0.07, miss: 0.56, write: 0.56, out: 1.68 }[m] || null);
const P = {
  'deepseek-v4.1-flash': { hit: 0.07, miss: 0.56, write: 0.56, out: 1.68 },
  'mimo-v2.6-flash': { hit: 0.07, miss: 0.56, write: 0.56, out: 1.68 }
};
let tok = 0, cost = 0, n = 0, outs = 0;
for (const r of turns.values()) {
  if (r.t < dayAgo) continue;
  const b = r.b || {};
  tok += (b.cacheMiss || 0) + (b.cacheHit || 0) + (b.cacheWrite || 0) + (b.output || 0);
  outs += b.output || 0;
  n += 1;
}
console.log('\n账本（最近 24h）: 回合', n, 'token', (tok / 1e6).toFixed(2) + 'M', 'output', (outs / 1e3).toFixed(0) + 'k');
console.log('平均每回合 token:', Math.round(tok / Math.max(1, n)));
