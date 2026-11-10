import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const old = '|几星|精二|专精|模组|立绘/';
const neu = '|几星|精二|专精|模组|立绘|人设|外貌|外观|经历|身世|父亲|潘乔|龙舌兰|多索雷斯|玻利瓦尔|罗德岛|密录|你叫什么/';
if (t.includes(old) && !t.includes('人设|外貌')) {
  t = t.replace(old, neu);
  fs.writeFileSync(p, t, 'utf8');
  console.log('patched');
} else console.log('MISS or already', t.includes('人设|外貌'));
