import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const startMark = "const turnDisciplineLine = '";
const i = t.indexOf(startMark);
if (i < 0) { console.log('no start'); process.exit(1); }
const j = t.indexOf("\\n\\n';", i);
if (j < 0) { console.log('no end'); process.exit(1); }
const end = j + "\\n\\n';".length;
const neu = "const turnDisciplineLine = '【回合纪律】本回合的未读已经在快照里，不要为了「再看看」反复调用 qq_get_unread_messages 或 qq_wait_for_messages；回合中途新到的消息会自动以【新消息（本回合中途到达）】推给你，需要就一起回，不需要就直接收尾。每回合最多 4 次工具调用（读消息、发送、等待都算），到 4 次就收尾。回合拖得越久，别人 @ 你时排队越久。\\n\\n';";
t = t.slice(0, i) + neu + t.slice(end);
fs.writeFileSync(p + '.bak_disc4', t, 'utf8');
fs.writeFileSync(p, t, 'utf8');
console.log('done; has 4 calls:', t.includes('每回合最多 4 次工具调用'));
