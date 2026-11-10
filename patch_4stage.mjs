// 1) 好感度改为四种阶段：陌生 0 / 熟悉 25 / 信赖 50 / 依赖 75
// 2) B 站视频总结改成更详细的 3~5 条
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const oldStages = `  const AFFECTION_STAGES = [
    { min: 100, name: '唯一', hint: '只对他这样，其他人一律隔着距离；会直白地表达占有和依赖' },
    { min: 90, name: '依恋', hint: '会惦记、会吃醋、会等他上线；他不来时情绪会低' },
    { min: 75, name: '依赖', hint: '主动靠近、会把判断权交给他；被留在原地会不安但不说出口' },
    { min: 60, name: '信任', hint: '会说自己以前的事、会求助；对别人仍然收着' },
    { min: 45, name: '亲近', hint: '放松、会接梗、允许对方靠得近一点' },
    { min: 30, name: '熟悉', hint: '会接话、偶尔反问，但不会主动找话题' },
    { min: 15, name: '认识', hint: '会回应，但不延伸话题，不主动搭话' },
    { min: 0, name: '陌生', hint: '客气、疏离、句子很短；不主动、不解释、不寒暄' }
  ];`;

const newStages = `  const AFFECTION_STAGES = [
    { min: 75, name: '依赖', hint: '主动靠近、会把判断权交出去；他不在会等，被留在原地会不安但不说出口' },
    { min: 50, name: '信赖', hint: '会说自己的事（父亲、过去、害怕的），会求助；对别人仍然收着' },
    { min: 25, name: '熟悉', hint: '会接话、偶尔反问；记得对方说过的事，但不会主动提起' },
    { min: 0, name: '陌生', hint: '客气、疏离、句子很短；不主动、不解释、不寒暄' }
  ];`;

if (!t.includes(oldStages)) { console.log('MISS stages'); } else { t = t.replace(oldStages, newStages); console.log('stages -> 4'); }

// 默认值：有历史记录的会话从「依赖 75」起步，新会话从 0（陌生）起步；私聊拉满 100
const oldDefault = `  function affectionDefaultV2(key, st) {
    // 私聊默认拉满（100 唯一），且不参与涨落；群聊：有历史从依赖 75 起步，新群从陌生 0 起步。
    if (String(key).startsWith('private:')) return 100;
    const hasHistory = !!(st && ((Array.isArray(st.recentMessages) && st.recentMessages.length > 0) || st.lastIncomingAt));
    return hasHistory ? 75 : 0;
  }`;
const newDefault = `  function affectionDefaultV2(key, st) {
    // 私聊默认拉满（100），且不参与涨落；群聊：有历史从依赖 75 起步，新群从陌生 0 起步。
    if (String(key).startsWith('private:')) return 100;
    const hasHistory = !!(st && ((Array.isArray(st.recentMessages) && st.recentMessages.length > 0) || st.lastIncomingAt));
    return hasHistory ? 75 : 0;
  }`;
if (!t.includes(oldDefault)) { console.log('MISS default'); } else { t = t.replace(oldDefault, newDefault); console.log('default updated'); }

// B 站总结更详细
const oldBili = '（用你自己的口吻在这个会话里回 1~2 条总结，每条不超过 60 字；如果刚才已经说过看不了，就自然补一句“我又看了看…”，不要提系统/素材/预取。）';
const newBili = '（用你自己的口吻把这个视频讲清楚：分 3~5 条发，总共 150~300 字。要写到：① 这个视频到底在讲什么、结论是什么；② 2~3 个具体的信息点（情节/数据/观点/画面），能让人不看视频也知道内容；③ 你自己的一句评价或感觉。不要复述标题、不要用“第一点第二点”这种报告腔，不要提系统/素材/预取；如果刚才已经说过看不了，就自然补一句“我又看了看…”。）';
if (!t.includes(oldBili)) { console.log('MISS bili text'); } else { t = t.replace(oldBili, newBili); console.log('bili instruction updated'); }

if (t !== before) {
  fs.writeFileSync(p + '.bak_4stage', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('bridge written');
} else console.log('no change');
