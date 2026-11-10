// 唤醒提示词里加“回合纪律”（修正正则：JS 不支持 (?m)）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const lineText = '【回合纪律】这个回合只处理「当前这批未读」：看完、该回的回完就结束，不要在回合里反复等新消息（qq_wait_for_messages 单次最多 60 秒）；睡觉前才做观察，观察一次就够。回合拖得越久，别人 @ 你时排队越久，回复越慢。\\n\\n';
const re = /^([ \t]*)const base = ([^;]+);$/m;
const m = t.match(re);
if (m && !t.includes('【回合纪律】')) {
  const indent = m[1];
  const def = `${indent}const turnDisciplineLine = '${lineText}';\n`;
  const newBase = `${indent}const base = turnDisciplineLine + ${m[2]};`;
  t = t.replace(m[0], def + newBase);
  console.log('inserted');
} else {
  console.log('MISS base or already present', Boolean(m), t.includes('【回合纪律】'));
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_turndiscipline', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
