import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const buf = fs.readFileSync(file);
const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const frames = [];
let start = 0;
for (let i = 1; i < buf.length - 3; i++) {
  if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) {
    frames.push(buf.subarray(start, i));
    start = i;
  }
}
frames.push(buf.subarray(start));

let text = '';
let ok = 0;
for (const f of frames) {
  try {
    text += zlib.zstdDecompressSync(f).toString('utf8');
    ok += 1;
  } catch {}
}
console.log('frames', frames.length, 'decompressed', ok, 'chars', text.length);
const lines = text.split('\n').filter(Boolean);
console.log('jsonl lines', lines.length);

// 统计最近的工具调用
const toolCalls = [];
const turns = new Set();
for (const l of lines) {
  let o;
  try { o = JSON.parse(l); } catch { continue; }
  const s = JSON.stringify(o);
  const m = s.match(/"toolName":"([^"]+)"/g);
  if (m) for (const x of m) toolCalls.push(x.slice(12, -1));
  const tm = s.match(/"turnId":"([^"]+)"/);
  if (tm) turns.add(tm[1]);
}
console.log('total toolCalls', toolCalls.length, 'turns', turns.size);
const counts = {};
for (const t of toolCalls) counts[t] = (counts[t] || 0) + 1;
console.log('top tools:', Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => k + ':' + v).join(', '));
