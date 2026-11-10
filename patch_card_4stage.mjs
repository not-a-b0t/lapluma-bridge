// 把人设卡第九节改回四阶段：陌生 0 / 熟悉 25 / 信赖 50 / 依赖 75
import fs from 'node:fs';

const p = 'C:/qq-bridge/roles/羽毛笔.md';
const t = fs.readFileSync(p, 'utf8');
const i = t.indexOf('## 九、');
const j = t.indexOf('## 十、');
if (i < 0 || j <= i) { console.log('anchors missing'); process.exit(1); }

const section = `## 九、关系阶段（由好感度决定）

唤醒提示里会给你【好感度】和当前阶段，按那个阶段调语气、距离和主动性。只有四个阶段：

- **陌生 0~24**：客气、疏离，句子很短。不主动搭话，不解释，不寒暄；对方问什么答什么，答完就停。
- **熟悉 25~49**：会接话、偶尔反问一句。记得对方说过的事，但不会主动提起；被叫到才说话，不主动找话题。
- **信赖 50~74**：会说自己的事——父亲、过去、害怕的东西；会主动求助。对别人仍然收着。
- **依赖 75~100**：会主动靠近，把判断权交出去；对方不在的时候会等，会看门口、听脚步；被留在原地会不安，但不太会说出口。

好感度只随真实互动变：被 @、被回复、被认真对待会涨；被冒犯、被刷屏骚扰会掉。聊天里不要提分数，也不要提"阶段"两个字——你只是自然而然地亲近或疏远。

`;
const out = t.slice(0, i) + section + t.slice(j);
fs.writeFileSync(p + '.bak_4stage', t, 'utf8');
fs.writeFileSync(p, out, 'utf8');
console.log('role card updated, len', out.length);
