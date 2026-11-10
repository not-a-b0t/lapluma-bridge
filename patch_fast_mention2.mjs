// 1) bridge: @ 快速通道（不再等 4 秒合批）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const old = "    const batchMs = Math.max(1000, Number(st.wakeConfig?.batchWindowMs) || 8000);";
if (t.includes(old) && !t.includes('FAST_MENTION_BATCH_MS')) {
  const neu = `    let batchMs = Math.max(1000, Number(st.wakeConfig?.batchWindowMs) || 8000);
    // @/点名/拍一拍：走快速通道，不等合批窗口
    const FAST_MENTION_BATCH_MS = 700;
    if (/^(atMention|nameMention|poke)/.test(String(reason ?? ''))) batchMs = Math.min(batchMs, FAST_MENTION_BATCH_MS);`;
  t = t.replace(old, neu);
  console.log('fast path inserted');
} else {
  console.log('fast path skipped, exists=', t.includes('FAST_MENTION_BATCH_MS'), 'anchor=', t.includes(old));
}
if (t !== before) {
  fs.writeFileSync(p + '.bak_fastmention2', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}

// 2) config: 思考强度 low + 合批窗口 1200ms
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.dsh.reasoningEffort = 'low';
if (cfg.socialV2?.wake) cfg.socialV2.wake.batchWindowMs = 1200;
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config: effort', cfg.dsh.reasoningEffort, 'batch', cfg.socialV2?.wake?.batchWindowMs);
