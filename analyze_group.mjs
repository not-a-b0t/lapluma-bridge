// 分析 group:745535667 的回复耗时
import fs from 'node:fs';

const KEY = 'group:745535667';
const lines = fs.readFileSync('C:/qq-bridge/state/bridge.log', 'utf8').split('\n');
const ts = (s) => {
  const m = /^(\d{2}):(\d{2}):(\d{2})/.exec(s);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};
const wakes = [];
const sends = [];
const busy = [];
const recv = [];
for (const raw of lines) {
  const line = raw.trim();
  const t = ts(line);
  if (t == null || !line.includes(KEY)) continue;
  if (/\[reserved2\] 唤醒 /.test(line)) wakes.push({ t, reason: (/唤醒 \S+（([^）]+)）/.exec(line) || [])[1] || '?' });
  else if (/工具统一发送/.test(line)) sends.push({ t, n: Number((/成功 (\d+)\//.exec(line) || [])[1] || 0) });
  else if (/会话繁忙，暂存唤醒原因/.test(line)) busy.push({ t, reason: (/([a-zA-Z]+)@seq/.exec(line) || [])[1] || '?' });
  else if (/唤醒原因|计划唤醒/.test(line)) recv.push({ t, line: line.slice(0, 80) });
}
console.log('wakes', wakes.length, 'sends', sends.length, 'busy', busy.length);

// 每次唤醒到下一次发送
const lat = [];
for (const w of wakes) {
  const s = sends.find((x) => x.t >= w.t);
  if (s) lat.push({ reason: w.reason, sec: s.t - w.t, msgs: s.n });
}
lat.sort((a, b) => a.sec - b.sec);
if (lat.length) {
  const med = lat[Math.floor(lat.length / 2)];
  console.log('wake→send n=', lat.length, 'median', med.sec + 's', 'p90', lat[Math.floor(lat.length * 0.9)].sec + 's', 'max', lat[lat.length - 1].sec + 's');
  console.log('最近 12 次:', lat.slice(-12).map((x) => `${x.reason}:${x.sec}s(${x.msgs}条)`).join(' | '));
}

// 每次发送前有多少次模型调用？用 token-usage 看该群最近 turn
const usageFile = 'C:/qq-bridge/state/token-usage.jsonl';
if (fs.existsSync(usageFile)) {
  const rows = fs.readFileSync(usageFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const mine = rows.filter((r) => String(r.key || '').includes('745535667'));
  console.log('usage rows for group', mine.length);
  const last = mine.slice(-3);
  for (const r of last) console.log('row', JSON.stringify({ k: r.k, turn: r.turn, step: r.step, model: r.model, b: r.b }).slice(0, 220));
}
