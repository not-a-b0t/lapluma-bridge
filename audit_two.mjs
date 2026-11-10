import fs from 'node:fs';
const marks = {
  fast: 'fastReplyV2', digest: '你们最近聊到', discipline: '【回合纪律】', affStages: 'AFFECTION_STAGES',
  slim: 'startContextSlimV2', biliGroup: 'biliGroupLast', biliBrief: 'queueBiliBriefFollowUp',
  antiAI: '评分式接单话', kw: "mustReplyKeywords: ['羽毛笔'", toolmap: "sendImage: 'qq_draw'",
  singCover: '羽毛笔-${spoken}', clip: 'clip = true',
};
for (const f of ['bridge.js.bak_fastpath2', 'bridge.js.bak_memsync', 'bridge.js.bak_turndiscipline', 'bridge.js']) {
  const p = 'C:/qq-bridge/src/' + f;
  try {
    const t = fs.readFileSync(p, 'utf8');
    const bits = Object.keys(marks).map((k) => (t.includes(marks[k]) ? '1' : '0')).join('');
    console.log(f, bits, t.length);
  } catch (e) { console.log(f, 'ERR', e.message); }
}
console.log('order', Object.keys(marks).join(' '));
