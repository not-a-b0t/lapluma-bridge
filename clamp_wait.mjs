// 限制回合内等待：qq_wait_for_messages 单次最多 60 秒
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/mcp-snowluma-safe.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const oldDesc = "timeoutMs: z.number().optional().describe('等待预算毫秒数，默认 30000、最大 600000；reply 达到静默即返回，不必等满；沉睡前观察用 messages 并传 300000')";
const newDesc = "timeoutMs: z.number().optional().describe('等待预算毫秒数，默认 15000、最大 60000（桥接会强制截断）；reply 达到静默即返回，不必等满；沉睡前观察用 messages，单次最多 60 秒，需要更久就多调几次，不要在一个回合里死等')";
if (t.includes(oldDesc)) { t = t.replace(oldDesc, newDesc); console.log('desc updated'); } else console.log('MISS desc');

// 在 handler 里改写 timeoutMs
const anchor = "async ({ key, token, purpose, timeoutMs, minNewMessages, quietMs }) => {";
if (t.includes(anchor) && !t.includes('__waitClamped')) {
  t = t.replace(anchor, anchor + "\n    // 回合内等待上限 60 秒：避免一个回合被 qq_wait_for_messages 拖成几十分钟\n    const __waitClamped = Math.min(60000, Math.max(1000, Number(timeoutMs) || 15000));\n    timeoutMs = __waitClamped;");
  console.log('clamp inserted');
} else console.log('MISS handler anchor');

if (t !== before) {
  fs.writeFileSync(p + '.bak_waitclamp', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}

// 配置：沉睡前观察门槛 4 分钟 -> 2 分钟
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
if (cfg.socialV2?.wake) {
  cfg.socialV2.wake.preSleepWaitMs = 120000;
}
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('preSleepWaitMs ->', cfg.socialV2?.wake?.preSleepWaitMs);
