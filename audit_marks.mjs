// 审计备份里的补丁完整度
import fs from 'node:fs';
import path from 'node:path';

const marks = {
  fast: 'fastReplyV2',
  digest: '你们最近聊到',
  discipline: '【回合纪律】',
  affStages: 'AFFECTION_STAGES',
  slim: 'startContextSlimV2',
  biliGroup: 'biliGroupLast',
  biliBrief: 'queueBiliBriefFollowUp',
  antiAI: '评分式接单话',
  kw: "mustReplyKeywords: ['羽毛笔'",
  toolmap: "sendImage: 'qq_draw'",
  singCover: '羽毛笔-${spoken}',
  clip: 'clip = true',
};
const dir = 'C:/qq-bridge/src';
const rows = [];
for (const f of fs.readdirSync(dir)) {
  if (!f.startsWith('bridge.js')) continue;
  const full = path.join(dir, f);
  const st = fs.statSync(full);
  if (!st.isFile() || st.size > 2_000_000) continue;
  let t = '';
  try { t = fs.readFileSync(full, 'utf8'); } catch { continue; }
  const bits = Object.keys(marks).map((k) => (t.includes(marks[k]) ? '1' : '0')).join('');
  rows.push({ score: bits.split('').filter((x) => x === '1').length, name: f, bits, size: st.size, mtime: st.mtime.toISOString() });
}
rows.sort((a, b) => b.score - a.score);
console.log('order:', Object.keys(marks).join(' '));
for (const r of rows.slice(0, 8)) console.log(r.score, r.bits, r.name, r.size, r.mtime);
