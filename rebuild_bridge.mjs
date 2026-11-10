// 用 9 项补丁齐全的备份做底座，再补上 fast path / 回合纪律 / 四阶段
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const SRC = 'C:/qq-bridge/src';
const run = (p) => {
  try {
    const out = execFileSync('C:/Program Files/nodejs/node.exe', [p], { encoding: 'utf8', timeout: 60000 });
    console.log('==', p, '\n' + out.trim());
  } catch (e) {
    console.log('==', p, 'ERR', e.message);
  }
};

fs.copyFileSync(`${SRC}/bridge.js`, `${SRC}/bridge.js.bak_before_rebuild`);
fs.copyFileSync(`${SRC}/bridge.js.bak_media-20261030-0737`, `${SRC}/bridge.js`);
console.log('restored from bak_media-20261030-0737');

run('C:/qq-bridge/patch_4stage.mjs');
run('C:/qq-bridge/add_turn_discipline2.mjs');
run('C:/qq-bridge/apply_fastpath_snippet.mjs');
run('C:/qq-bridge/fast_memory_digest.mjs');

const t = fs.readFileSync(`${SRC}/bridge.js`, 'utf8');
const marks = { fast: 'fastReplyV2', digest: '你们最近聊到', discipline: '【回合纪律】', aff4: "name: '依赖'" };
for (const [k, v] of Object.entries(marks)) console.log('mark', k, t.includes(v));
console.log('len', t.length);
