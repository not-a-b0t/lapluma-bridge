import fs from 'node:fs';
import zlib from 'node:zlib';

const file = process.argv[2];
const buf = fs.readFileSync(file);
const frames = [];
let start = 0;
for (let i = 1; i < buf.length - 3; i++) {
  if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) { frames.push(buf.subarray(start, i)); start = i; }
}
frames.push(buf.subarray(start));
let text = '';
for (const f of frames) { try { text += zlib.zstdDecompressSync(f).toString('utf8'); } catch {} }
const lines = text.split('\n').filter(Boolean);
const ev = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

const turns = new Map(); // turn -> {calls:[], firstT, lastT, steps:Set}
let toolsSchema = null;
for (const e of ev) {
  if (e.type === 'request/header' && toolsSchema == null) {
    const tools = e.data?.header?.tools;
    if (Array.isArray(tools)) toolsSchema = { count: tools.length, chars: JSON.stringify(tools).length };
  }
  if (e.type === 'tool/call') {
    const t = e.data?.turn; const step = e.data?.step;
    const rec = turns.get(t) || { calls: [], steps: new Set(), first: e.time, last: e.time };
    rec.calls.push(e.data?.name || '?');
    rec.steps.add(step);
    rec.last = e.time;
    turns.set(t, rec);
  }
  if (e.type === 'assistant/message') {
    const t = e.data?.turn;
    const rec = turns.get(t);
    if (rec) { rec.last = Math.max(rec.last, e.time); }
  }
}
if (toolsSchema) console.log('tools schema', toolsSchema.count, 'tools,', toolsSchema.chars, 'chars');
const rows = [...turns.entries()].sort((a, b) => a[0] - b[0]);
console.log('turns with tool calls:', rows.length);
for (const [t, r] of rows.slice(-8)) {
  const dur = Math.round((r.last - r.first) / 1000);
  const counts = {};
  for (const n of r.calls) counts[n] = (counts[n] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k.replace('mcp__snowluma__', '') + ':' + v).join(' ');
  console.log(`turn ${t}: ${r.calls.length} calls, ${r.steps.size} steps, ${dur}s | ${top}`);
}
// 最常用工具总览
const all = {};
for (const [, r] of rows) for (const n of r.calls) all[n] = (all[n] || 0) + 1;
console.log('ALL:', Object.entries(all).sort((a, b) => b[1] - a[1]).map(([k, v]) => k.replace('mcp__snowluma__', '') + ':' + v).join(', '));
