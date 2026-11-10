// 回滚上一轮的 batch / 思考档位改动（只动这几项，不覆盖别人改的 modelRoutes 等）
import fs from 'node:fs';

// 1) config：逐项回滚
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
const beforeEffort = cfg.dsh.reasoningEffort;
cfg.dsh.reasoningEffort = '';
delete cfg.dsh.skipReasoningEffort;
if (cfg.socialV2?.wake) {
  cfg.socialV2.wake.batchWindowMs = 4000;
  if (typeof cfg.socialV2.wake.recommendedHint === 'string') {
    cfg.socialV2.wake.recommendedHint = cfg.socialV2.wake.recommendedHint
      .replace('另外 batchWindowMs 保持 1000~1500，不要设成 8 秒这种大值——那会让别人 @ 你之后多等好几秒。', '')
      .trim();
  }
}
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config rolled back: effort', JSON.stringify(beforeEffort), '-> "" , skip removed, batch 4000');

// 2) 会话 batchWindow 回滚到 4000
const sp = 'C:/qq-bridge/state/social-v2.json';
const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
let n = 0;
for (const [, c] of Object.entries(j.conversations)) {
  if (c.wakeConfig) { c.wakeConfig.batchWindowMs = 4000; n += 1; }
}
fs.writeFileSync(sp, JSON.stringify(j), 'utf8');
console.log('batchWindow reverted on', n, 'conversations');

// 3) bridge.js 代码回滚（只撤我们加的 hunk）
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const reps = [
  ["    const skipEffort = cfg.dsh?.skipReasoningEffort === true;\n    const effort = route.effort || (skipEffort ? '' : REASONING_EFFORT_DEFAULT);",
   "    const effort = route.effort || REASONING_EFFORT_DEFAULT;"],
  ["        if (!reasoningEffortUnsupported && effort) args.reasoningEffort = effort;",
   "        if (!reasoningEffortUnsupported) args.reasoningEffort = effort;"],
  ["    if (cfg.dsh.skipReasoningEffort === true) { cfg.dsh.reasoningEffort = ''; } else cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);",
   "    cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);"],
  ["    let batchMs = Math.max(1000, Number(st.wakeConfig?.batchWindowMs) || 8000);\n    // @/点名/拍一拍：走快速通道，不等合批窗口\n    const FAST_MENTION_BATCH_MS = 700;\n    if (/^(atMention|nameMention|poke)/.test(String(reason ?? ''))) batchMs = Math.min(batchMs, FAST_MENTION_BATCH_MS);",
   "    const batchMs = Math.max(1000, Number(st.wakeConfig?.batchWindowMs) || 8000);"],
];
let applied = 0;
for (const [a, b] of reps) {
  if (t.includes(a)) { t = t.replace(a, b); applied += 1; }
}
console.log('bridge hunks reverted:', applied, '/', reps.length);
if (t !== before) {
  fs.writeFileSync(p + '.bak_rollback', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
