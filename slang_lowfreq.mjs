// 黑话学习降频：全局最短间隔（默认 72 小时）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 插入全局节流工具
const helper = `
  // 黑话学习全局节流：默认 72 小时只跑一次（写 state/slang-last-run.json）
  const SLANG_LAST_RUN_FILE = path.join(STATE_DIR, 'slang-last-run.json');
  function slangLastRunAt() {
    try { return Number(JSON.parse(fs.readFileSync(SLANG_LAST_RUN_FILE, 'utf8')).at) || 0; } catch { return 0; }
  }
  function markSlangRun() {
    try { fs.writeFileSync(SLANG_LAST_RUN_FILE, JSON.stringify({ at: Date.now() }), 'utf8'); } catch {}
  }
`;
if (!t.includes('SLANG_LAST_RUN_FILE')) {
  const anchor = '  function maybeQueueSlangExtraction(key) {';
  if (t.includes(anchor)) { t = t.replace(anchor, helper + '\n' + anchor); done.push('helper'); }
}

// 2) 入口处检查全局间隔
const anchor2 = "    if (cfg.slang?.enabled === false) return;\n    if (!dshReady) return;\n    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 300000);";
if (t.includes(anchor2) && !t.includes('minIntervalMs')) {
  t = t.replace(anchor2, "    if (cfg.slang?.enabled === false) return;\n    if (!dshReady) return;\n    const minInterval = Number(cfg.slang?.minIntervalMs ?? 72 * 3600 * 1000);\n    if (minInterval > 0 && Date.now() - slangLastRunAt() < minInterval) return;\n    const cooldown = Number(cfg.slang?.extractCooldownMs ?? 300000);");
  done.push('gate');
}

// 3) 真正跑提取时记录时间
const anchor3 = "  async function runSlangExtraction(key) {\n    if (cfg.slang?.enabled === false) return;";
if (t.includes(anchor3) && !t.includes('markSlangRun();\n')) {
  t = t.replace(anchor3, anchor3 + "\n    markSlangRun();");
  done.push('mark');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_slang3d', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');

// 4) 配置
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.slang = { ...(cfg.slang || {}) };
cfg.slang.enabled = true;
cfg.slang.minIntervalMs = 72 * 3600 * 1000;
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config slang.minIntervalMs =', cfg.slang.minIntervalMs);
