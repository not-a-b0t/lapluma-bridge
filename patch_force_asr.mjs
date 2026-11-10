import fs from 'node:fs';
const p = 'C:/qq-bridge/dsh-tools/bili-brief/brief.mjs';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const anchor = "  if (subtitleText) lines.push(`字幕节选：${trim(subtitleText, 2600)}`)";
if (!t.includes('BILI_FORCE_ASR')) {
  t = t.replace(anchor, "  if (process.env.BILI_FORCE_ASR === '1') subtitleText = ''\n" + anchor);
}
if (t !== before) {
  fs.writeFileSync(p, t, 'utf8');
  console.log('force-asr flag added');
} else console.log('flag already present or anchor missing:', t.includes('BILI_FORCE_ASR'));
