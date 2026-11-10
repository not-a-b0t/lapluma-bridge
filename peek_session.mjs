import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const buf = fs.readFileSync(file);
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
for (const f of frames) { try { text += zlib.zstdDecompressSync(f).toString('utf8'); } catch {} }
const lines = text.split('\n').filter(Boolean);
for (const l of lines.slice(0, 3)) console.log('LINE:', l.slice(0, 400));
console.log('---');
// 找含 tool 的行
const toolLines = lines.filter((l) => /tool/i.test(l));
console.log('lines containing tool:', toolLines.length);
for (const l of toolLines.slice(0, 5)) console.log('T:', l.slice(0, 500));
