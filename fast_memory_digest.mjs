// 快速通道 prompt 里加入共享记忆摘要：活跃话题 + 对这个人的印象 + 好感度阶段
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const old = "    const userPrompt = ['最近的聊天记录：', ...lines, '', '现在有人' + (reason.startsWith('atMention') ? '@你' : '叫你') + '，你要回一条。当前好感度阶段：' + stage.name + '。', '只输出要发的话本身，最多两条，每条一行。'].join('\\n');";
const neu = `    // 共享记忆摘要：和 agent 用同一份 state，避免两边说法不一致
    const topics = (st.activeTopics || []).filter((x) => x && x.text).slice(-3).map((x) => String(x.text).slice(0, 40));
    const speakerId = String((history.filter((m) => !m.isSelf).slice(-1)[0] || {}).userId || '');
    const imp = speakerId && st.memberImpressions ? st.memberImpressions[speakerId] : null;
    const impText = imp ? (typeof imp === 'string' ? imp : String(imp.summary || imp.text || imp.note || '')) : '';
    const memoryLines = [];
    if (topics.length) memoryLines.push('你们最近聊到：' + topics.join('；'));
    if (impText) memoryLines.push('你对这个人的印象：' + impText.slice(0, 120));
    const userPrompt = ['最近的聊天记录：', ...lines, '', ...memoryLines, '', '现在有人' + (reason.startsWith('atMention') ? '@你' : '叫你') + '，你要回一条。当前好感度阶段：' + stage.name + '。', '只输出要发的话本身，最多两条，每条一行。'].join('\\n');`;
if (t.includes(old)) { t = t.replace(old, neu); console.log('memory digest added'); } else console.log('MISS prompt anchor');

if (t !== before) {
  fs.writeFileSync(p + '.bak_memsync', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
