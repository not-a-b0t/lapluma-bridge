import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.join(process.env.USERPROFILE, '.dsh', 'sessions', '--C-qq-bridge-state-agents--');
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
function decAll(file) {
  const buf = fs.readFileSync(file);
  const idx = []; let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) >= 0) { idx.push(i); i += 4; }
  const out = [];
  for (let k = 0; k < idx.length; k++) {
    const s = idx[k], e = k + 1 < idx.length ? idx[k + 1] : buf.length;
    try { out.push(zlib.zstdDecompressSync(buf.slice(s, e)).toString('utf8')); } catch {}
  }
  return out.join('');
}
const dirs = fs.readdirSync(root)
  .map((d) => ({ d, t: fs.statSync(path.join(root, d, 'session.v4.jsonl.zstd')).mtimeMs }))
  .sort((a, b) => b.t - a.t).slice(0, 1);
for (const { d } of dirs) {
  const text = decAll(path.join(root, d, 'session.v4.jsonl.zstd'));
  const lines = text.split('\n').filter(Boolean);
  const hdrLine = lines.filter((l) => l.includes('request/header')).pop();
  if (!hdrLine) { console.log('no header in', d); continue; }
  const hdr = JSON.parse(hdrLine);
  const tools = hdr.data.header.tools || [];
  const toolsJson = JSON.stringify(tools);
  const firstUser = lines.find((l) => l.includes('user/message'));
  const userLen = firstUser ? (JSON.parse(firstUser).data.content || []).map((c) => c.text || '').join('').length : 0;
  console.log('session', d, 'tools', tools.length);
  console.log('tools JSON chars', toolsJson.length, '≈ tokens', Math.round(toolsJson.length / 1.6));
  console.log('first user msg chars', userLen, '≈ tokens', Math.round(userLen / 1.5));
  const byServer = {};
  for (const t of tools) {
    const ns = t.name.split('__')[1] || 'local';
    byServer[ns] = (byServer[ns] || 0) + JSON.stringify(t).length;
  }
  for (const [k, v] of Object.entries(byServer).sort((a, b) => b[1] - a[1])) {
    console.log('  ', k, v, 'chars ≈', Math.round(v / 1.6), 'tokens');
  }
}
