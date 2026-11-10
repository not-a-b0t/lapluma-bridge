// 修 1：回合纪律被插到了语音库模糊匹配里（破坏了文件名匹配）
// 修 2：快速通道 → agent 交接提示，避免重复回答同一话题
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 移除误插在语音库里的定义与拼接
const badLine = "        const turnDisciplineLine = '【回合纪律】这个回合只处理「当前这批未读」：看完、该回的回完就结束，不要在回合里反复等新消息（qq_wait_for_messages 单次最多 60 秒）；睡觉前才做观察，观察一次就够。每回合最多 6 次工具调用（读消息、发送、等待都算），到 6 次就收尾，别一直加。回合拖得越久，别人 @ 你时排队越久，回复越慢。\\n\\n';\n";
if (t.includes(badLine)) { t = t.replace(badLine, ''); done.push('remove-misplaced-def'); }
t = t.replace("const base = turnDisciplineLine + path.basename(x.name).toLowerCase();", "const base = path.basename(x.name).toLowerCase();");
if (t.includes('const base = path.basename(x.name).toLowerCase();')) done.push('restore-voice-matcher');

// 2) 在真正的唤醒 prompt 组装处定义纪律行 + 交接行
const anchor = "    const base = roleLine + identityLine + tokenLine + initialPromptLine + personaLine + antiAiLine";
if (t.includes(anchor) && !t.includes('buildFastHandoffV2')) {
  const defs = `    // 回合纪律：控制 agent 单回合的工具调用与时长
    const turnDisciplineLine = '【回合纪律】这个回合只处理「当前这批未读」：看完、该回的回完就结束，不要在回合里反复等新消息（qq_wait_for_messages 单次最多 60 秒）；睡觉前才做观察，观察一次就够。每回合最多 6 次工具调用（读消息、发送、等待都算），到 6 次就收尾。回合拖得越久，别人 @ 你时排队越久。\\n\\n';
    const fastHandoffLine = buildFastHandoffV2(st);
`;
  t = t.replace(anchor, defs + anchor.replace('const base = roleLine', 'const base = turnDisciplineLine + fastHandoffLine + roleLine'));
  done.push('insert-discipline-and-handoff');
}

// 3) 交接提示生成函数
if (!t.includes('function buildFastHandoffV2')) {
  const fn = `
  // 快速通道刚回过的内容，交接给 agent：避免切换形态后重复回答同一话题
  function buildFastHandoffV2(st) {
    try {
      const recent = (st.recentMessages || [])
        .filter((m) => m && m.isSelf && m.viaFast && Date.now() - Number(m.time || 0) < 30 * 60 * 1000)
        .slice(-4);
      if (!recent.length) return '';
      const lines = recent.map((m) => '- ' + String(m.plain || m.text || '').slice(0, 80)).join('\\n');
      return '【快速通道交接】你刚才已经用快速通道回过这些内容：\\n' + lines + '\\n\\n如果对方没有新的追问，不要重复这些话题或答案。\\n\\n';
    } catch {
      return '';
    }
  }
`;
  const a2 = '  function buildWakePromptV2(';
  if (t.includes(a2)) { t = t.replace(a2, fn + '\n' + a2); done.push('handoff-fn'); }
}

// 4) 快速通道写入的自身消息打上 viaFast 标记
const pushOld = "st.recentMessages.push({ seq: (st.lastUnreadSeq || 0) + 1, messageId: null, sender: '羽毛笔', userId: null, text: parts[i], plain: parts[i], tail: parts[i].slice(-200), quoteTargetIsSelf: false, isOwner: false, isSelf: true, media: [], hasMedia: false, forwardIds: [], hasForward: false, time: Date.now() });";
if (t.includes(pushOld) && !t.includes('viaFast: true')) {
  t = t.replace(pushOld, pushOld.replace('isSelf: true,', 'isSelf: true, viaFast: true,'));
  done.push('mark-viaFast');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_handoff', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
console.log('checks:', {
  misplaced: t.includes("const base = turnDisciplineLine + path.basename"),
  handoff: t.includes('buildFastHandoffV2'),
  viaFast: t.includes('viaFast: true'),
  disciplineInBase: t.includes('turnDisciplineLine + fastHandoffLine + roleLine')
});
