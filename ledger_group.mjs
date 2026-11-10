import fs from 'node:fs';
const FILE = 'C:/qq-bridge/state/token-usage.jsonl';
const rows = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const key = 'group:939242479';
const turns = rows.filter((r) => r.k === 'turn' && r.key === key);
console.log('turn samples for', key, turns.length);
const last = turns.slice(-6);
for (const r of last) {
  const b = r.b;
  console.log(new Date(r.t).toISOString(), 'in', b.cacheMiss + b.cacheWrite, 'cacheRead', b.cacheHit, 'out', b.output, r.provider + '/' + r.model);
}
const recent = turns.slice(-100);
const avgIn = recent.reduce((s, r) => s + (r.b.cacheMiss + r.b.cacheWrite), 0) / recent.length;
const avgCache = recent.reduce((s, r) => s + r.b.cacheHit, 0) / recent.length;
console.log('last100 avg input', Math.round(avgIn), 'avg cacheRead', Math.round(avgCache));
const sessions = new Set(turns.map((r) => r.sid));
console.log('sessions used', sessions.size);
