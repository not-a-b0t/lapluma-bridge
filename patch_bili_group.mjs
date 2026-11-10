// 修复 B 站视频资料：群聊也生效 + 更详细的总结要求
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

// 1) 去掉“只在私聊”限制
const oldGuard = "      if (!String(key).startsWith('private:')) return;\n      if (!msg || msg.isSelf) return;";
const newGuard = "      // 群聊和私聊都处理（原来只允许私聊，导致群里发链接完全没反应）\n      if (!msg || msg.isSelf) return;";
if (t.includes(oldGuard)) { t = t.replace(oldGuard, newGuard); console.log('guard removed'); } else console.log('MISS guard');

// 2) 详细总结指令
const oldText = '（用你自己的口吻在私聊里回 1~2 条总结，每条不超过 60 字；如果刚才已经说过看不了，就自然补一句“我又看了看…”，不要提系统/素材/预取。）';
const newText = '（用你自己的口吻把这个视频讲清楚：分 3~5 条发，总共 150~300 字。要写到：① 视频在讲什么、结论是什么；② 2~3 个具体信息点（情节/数据/观点/画面），让人不看视频也知道内容；③ 你自己的一句评价或感觉。不要复述标题、不要用“第一点第二点”这种报告腔，不要提系统/素材/预取；如果刚才已经说过看不了，就自然补一句“我又看了看…”。）';
if (t.includes(oldText)) { t = t.replace(oldText, newText); console.log('text updated'); } else console.log('MISS text');

// 3) 群里发言时把资料塞进唤醒提示的说明也调整
const oldNote = "对群友的发言，不要提“资料/预取”这些词。";
if (t.includes(oldNote)) { console.log('group note already present'); }

if (t !== before) {
  fs.writeFileSync(p + '.bak_bili_group', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('bridge updated, len', t.length);
} else console.log('no change');
