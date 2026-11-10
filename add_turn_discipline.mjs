// 唤醒提示词里加“回合纪律”：处理完当前未读就收尾，不要回合内反复等待
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const line = "【回合纪律】这个回合只处理「当前这批未读」：看完、该回的回完就结束，不要在回合里反复等新消息（qq_wait_for_messages 单次最多 60 秒）；睡觉前才做观察，观察一次就够。回合拖得越久，别人 @ 你时排队越久，回复越慢。\\n\\n";
const baseMatch = t.match(/(?m)^(\s*)const base = ([^;]+);/);
if (baseMatch && !t.includes('【回合纪律】')) {
  const indent = baseMatch[1];
  const expr = baseMatch[2];
  const def = `${indent}const turnDisciplineLine = '${line}';\n`;
  const newBase = `${indent}const base = turnDisciplineLine + ${expr};`;
  t = t.replace(baseMatch[0], def + newBase);
  console.log('turn discipline line inserted');
} else {
  console.log('MISS base or already inserted');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_turndiscipline', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('has line:', t.includes('【回合纪律】'));
