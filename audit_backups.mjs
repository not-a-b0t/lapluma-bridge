// 审计 bridge.js 与其备份，看看哪个版本补丁最全
import fs from 'node:fs';
import path from 'node:path';

const marks = {
  biliBrief: 'queueBiliBriefFollowUp',
  biliGroup: 'biliGroupLast',
  toolmap: "sendImage: 'qq_draw'",
  singCover: '羽毛笔-${spoken}',
  clip: 'clip = true',
  affStages: 'AFFECTION_STAGES',
  affBump: 'bumpAffectionV2',
  affPersist: 'affection: Number.isFinite',
  slim: 'startContextSlimV2',
  antiAI: '评分式接单话',
  kw: "mustReplyKeywords: ['羽毛笔'",
};

const dir = 'C:/qq-bridge/src';
const files = fs.readdirSync(dir).filter((f) => f.startsWith('bridge.js'));
const rows = [];
for (const f of files) {
  const full = path.join(dir, f);
  const st = fs.statSync(full);
  if (!st.isFile() || st.size > 3_000_000) continue;
  let t = '';
  try { t = fs.readFileSync(full, 'utf8'); } catch { continue; }
  const bits = Object.entries(marks).map(([k, v]) => (t.includes(v) ? '1' : '0')).join('');
  rows.push({ score: bits.split('').filter((x) => x === '1').length, size: st.size, name: f, bits, mtime: st.mtime.toISOString() });
}
rows.sort((a, b) => b.score - a.score || b.mtime.localeCompare(a.mtime));
console.log('order:', Object.keys(marks).join(' '));
for (const r of rows.slice(0, 16)) console.log(r.score, r.size, r.name, r.bits, r.mtime);
