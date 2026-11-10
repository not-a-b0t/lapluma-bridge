import fs from 'node:fs';

const lines = fs.readFileSync('C:/qq-bridge/state/bridge.log', 'utf8').split('\n');
const dayOf = (t) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : 'unknown';
};
const byDay = new Map();
let total = 0;
let escalate = 0;
for (const raw of lines) {
  const line = raw.trim();
  const m = /^\[?(\d{4}-\d{2}-\d{2})[ T]/.exec(line);
  const day = m ? m[1] : null;
  if (/\[fast\].*直连回复/.test(line)) {
    total += 1;
    if (day) byDay.set(day, (byDay.get(day) || 0) + 1);
  }
  if (/\[fast\].*升级到 agent/.test(line)) escalate += 1;
}
console.log('fast 直连回复总数', total, '升级到 agent', escalate);
for (const [d, n] of [...byDay.entries()].sort()) console.log(d, n);
// 日志覆盖的时间范围
const first = lines.find((l) => /\d{4}-\d{2}-\d{2}/.test(l));
const last = [...lines].reverse().find((l) => /\d{4}-\d{2}-\d{2}/.test(l));
console.log('log range sample:', (first || '').slice(0, 20), '->', (last || '').slice(0, 20));
