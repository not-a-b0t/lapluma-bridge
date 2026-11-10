// M1 省电待机：主动回复概率减半（probability 与 proactive 各减半）+ 标记 standby.mode=light
import fs from 'node:fs';

// 1) config
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.socialV2 = cfg.socialV2 || {};
cfg.socialV2.proactive = { ...(cfg.socialV2.proactive || {}) };
const oldProactive = Number(cfg.socialV2.proactive.probability);
cfg.socialV2.proactive.probability = Math.max(0, Number((oldProactive / 2).toFixed(3)));
cfg.socialV2.wake = { ...(cfg.socialV2.wake || {}) };
const oldRec = Number(cfg.socialV2.wake.recommendedProbability);
if (Number.isFinite(oldRec)) cfg.socialV2.wake.recommendedProbability = Math.max(0, Number((oldRec / 2).toFixed(3)));
cfg.socialV2.standby = { mode: 'light', updatedAt: Date.now() };
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('proactive', oldProactive, '->', cfg.socialV2.proactive.probability);
console.log('recommendedProbability', oldRec, '->', cfg.socialV2.wake.recommendedProbability);

// 2) 每个会话的 triggers.probability 减半
const sp = 'C:/qq-bridge/state/social-v2.json';
const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
let changed = 0;
for (const [, c] of Object.entries(j.conversations)) {
  const tr = c.wakeConfig && c.wakeConfig.triggers;
  if (tr && typeof tr.probability === 'number' && tr.probability > 0) {
    tr.probability = Math.max(0, Number((tr.probability / 2).toFixed(3)));
    changed += 1;
  }
}
fs.writeFileSync(sp, JSON.stringify(j), 'utf8');
console.log('conversation probability halved:', changed);
