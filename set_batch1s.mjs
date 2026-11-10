// 把所有会话的唤醒合批窗口调到 1 秒（@ 不再等 4 秒）
import fs from 'node:fs';
const p = 'C:/qq-bridge/state/social-v2.json';
const j = JSON.parse(fs.readFileSync(p, 'utf8'));
let n = 0;
for (const [k, c] of Object.entries(j.conversations)) {
  if (c.wakeConfig) {
    c.wakeConfig.batchWindowMs = 1000;
    n += 1;
  }
}
fs.writeFileSync(p, JSON.stringify(j), 'utf8');
console.log('updated', n, 'conversations');
