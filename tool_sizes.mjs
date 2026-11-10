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
const text = decAll(path.join(root, dirs[0].d, 'session.v4.jsonl.zstd'));
const hdrLine = text.split('\n').filter((l) => l.includes('request/header')).pop();
const tools = JSON.parse(hdrLine).data.header.tools;
const rows = tools.map((t) => ({ name: t.name, chars: JSON.stringify(t).length, desc: (t.description || '').length }));
rows.sort((a, b) => b.chars - a.chars);
for (const r of rows.slice(0, 22)) console.log(String(r.chars).padStart(6), 'desc', String(r.desc).padStart(5), r.name);
console.log('total chars', rows.reduce((s, r) => s + r.chars, 0));
