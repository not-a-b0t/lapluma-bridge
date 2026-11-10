import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
t = t.replace('|做一?[个张份]|来一?[首段句]|放一?[首段]', '');
t = t.replace('|搜|查|找|', '|搜|查|');
console.log('changed:', t !== before);
if (t !== before) {
  fs.writeFileSync(p + '.bak_kwrelax', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  fs.copyFileSync(p, 'C:/qq-bridge/src/bridge.golden.js');
}
