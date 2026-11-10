// 给 watchdog 加一条：bridge.js 补丁缺失就从 golden 恢复并重启 bridge
import fs from 'node:fs';

const p = 'C:/qq-bridge/watchdog.mjs';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const block = `
const BRIDGE = 'C:/qq-bridge/src/bridge.js';
const GOLDEN = 'C:/qq-bridge/src/bridge.golden.js';
const MARKS = ['fastReplyV2', '[[AGENT]]', '切回快速通道待命', '【回合纪律】', 'AFFECTION_STAGES', 'startContextSlimV2', '你们最近聊到'];
let lastBridgeCheck = 0;

function checkBridgePatches() {
  const now = Date.now();
  if (now - lastBridgeCheck < 5 * 60 * 1000) return;
  lastBridgeCheck = now;
  try {
    const src = fs.readFileSync(BRIDGE, 'utf8');
    const missing = MARKS.filter((m) => !src.includes(m));
    if (!missing.length) return;
    log('bridge.js 缺少补丁：' + missing.join(',') + '，从 golden 恢复');
    fs.copyFileSync(GOLDEN, BRIDGE);
    try { execFileSync('schtasks.exe', ['/end', '/tn', 'QQ-Bridge'], { timeout: 15000 }); } catch {}
    setTimeout(() => {
      try { execFileSync('schtasks.exe', ['/run', '/tn', 'QQ-Bridge'], { timeout: 15000 }); log('bridge 已按 golden 重启'); } catch (e) { log('重启 bridge 失败：' + e.message); }
    }, 4000);
  } catch (e) {
    log('bridge 补丁检查失败：' + e.message);
  }
}
`;

if (!t.includes('checkBridgePatches')) {
  t = t.replace("const state = { lastAlertAt: 0 };", block + "\nconst state = { lastAlertAt: 0 };");
  t = t.replace("async function tick() {", "async function tick() {\n  checkBridgePatches();");
  console.log('watchdog patched');
} else console.log('already patched');

if (t !== before) {
  fs.writeFileSync(p + '.bak_guard', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
