// 统计 bridge.log 里 @ 唤醒到发送的真实耗时，以及忙排队时长
import fs from 'node:fs';

const lines = fs.readFileSync('C:/qq-bridge/state/bridge.log', 'utf8').split('\n');
const ts = (s) => {
  const m = /^(\d{2}):(\d{2}):(\d{2})/.exec(s);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};
const wake = [];       // {key, reason, t}
const sends = [];      // {key, t, count}
const busy = [];       // {key, reason, t}
for (const raw of lines) {
  const line = raw.trim();
  const t = ts(line);
  if (t == null) continue;
  let m;
  if ((m = /\[reserved2\] 唤醒 (\S+)（([^）]+)）/.exec(line))) wake.push({ key: m[1], reason: m[2], t });
  else if ((m = /\[reserved2\] 工具统一发送 (\S+): 成功 (\d+)\/(\d+) 条/.exec(line))) sends.push({ key: m[1], t, count: Number(m[2]) });
  else if ((m = /\[reserved2\] 会话繁忙，暂存唤醒原因 (\S+)（([^@）]+)@seq(\d+)/.exec(line))) busy.push({ key: m[1], reason: m[2], t });
}
// 对每条唤醒找同 key 之后最近的一次发送
const lat = [];
for (const w of wake) {
  const s = sends.find((x) => x.key === w.key && x.t >= w.t);
  if (s) lat.push({ reason: w.reason, sec: s.t - w.t });
}
lat.sort((a, b) => a.sec - b.sec);
const byReason = {};
for (const x of lat) {
  byReason[x.reason] ??= [];
  byReason[x.reason].push(x.sec);
}
console.log('总唤醒', wake.length, '可配对', lat.length);
for (const [r, arr] of Object.entries(byReason)) {
  arr.sort((a, b) => a - b);
  const med = arr[Math.floor(arr.length / 2)];
  console.log(r, 'n=' + arr.length, 'median=' + med + 's', 'p90=' + arr[Math.floor(arr.length * 0.9)] + 's', 'max=' + arr[arr.length - 1] + 's');
}
console.log('忙排队事件', busy.length, '前 10:', busy.slice(0, 10).map((b) => `${b.key}@${b.t}s`).join(', '));
// 发送条数分布
const multi = sends.filter((s) => s.count > 1).length;
console.log('发送次数', sends.length, '多条发送', multi);
