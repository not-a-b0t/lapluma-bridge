// Scope the busy guard to the admin private chat, leaving group fast replies untouched.
import fs from 'node:fs';
const file = process.argv[2] || 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(file, 'utf8');
const before = t;
const old = "    // agent 正在跑（或已有待唤醒/排队投递）时不要抢快速通道，否则两边会各回一条、记忆互相打架\n    if (isConversationBusyV2(key, st)) return false;";
const neu = "    // 管理员私聊：agent 正在跑（或已有待唤醒/排队投递）时不要抢快速通道，否则两边会各回一条、记忆互相打架\n    if (String(key) === 'private:' + String(cfg.ownerQQ ?? '') && isConversationBusyV2(key, st)) return false;";
const count = t.split(old).length - 1;
if (count !== 1) {
  console.error('ANCHOR_COUNT=' + count);
  process.exit(2);
}
t = t.replace(old, neu);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(file, `${file}.bak_busy_scope_${stamp}`);
fs.writeFileSync(file, t, 'utf8');
console.log('PATCHED ' + file);
