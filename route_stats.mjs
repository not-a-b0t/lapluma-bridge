import fs from 'node:fs';

const lines = fs.readFileSync('C:/qq-bridge/state/bridge.log', 'utf8').split('\n');
const fast = [];
const wakes = [];
for (const raw of lines) {
  const line = raw.trim();
  let m;
  if ((m = /\[fast\] (\S+) (\S+) 直连回复/.exec(line))) fast.push({ key: m[1], reason: m[2] });
  else if ((m = /\[reserved2\] 唤醒 (\S+)（([^）]+)）/.exec(line))) wakes.push({ key: m[1], reason: m[2] });
  else if ((m = /\[fast\] (\S+) 回合结束/.exec(line))) fast.push({ key: m[1], reason: 'turnEnd(standby)' });
}
const tally = (arr) => {
  const t = {};
  for (const x of arr) {
    const kind = x.key.startsWith('private:') ? 'private' : 'group';
    const k = kind + ' / ' + x.reason;
    t[k] = (t[k] || 0) + 1;
  }
  return t;
};
console.log('== [fast] 直连（按会话类型/原因）==');
for (const [k, v] of Object.entries(tally(fast)).sort((a, b) => b[1] - a[1])) console.log(v, k);
console.log('\n== agent 唤醒（按会话类型/原因，最近日志）==');
for (const [k, v] of Object.entries(tally(wakes)).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(v, k);
