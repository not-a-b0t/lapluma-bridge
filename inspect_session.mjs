import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const KEY = 'group:745535667';
const sessions = JSON.parse(fs.readFileSync('C:/qq-bridge/state/sessions.json', 'utf8'));
const sid = sessions.sessions?.[KEY] || sessions[KEY];
console.log('sessionId', sid);
console.log('sessions keys sample', JSON.stringify(sessions).slice(0, 300));

const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json', 'utf8'));
console.log('contextSlim', JSON.stringify(cfg.socialV2?.contextSlim));

if (sid) {
  const dir = path.join(process.env.USERPROFILE, '.dsh', 'sessions', '--C-qq-bridge-state-agents--', sid);
  console.log('session dir exists', fs.existsSync(dir));
  if (fs.existsSync(dir)) {
    const files = fs.readdirSync(dir);
    console.log('files', files.join(', '));
    const zst = files.find((f) => f.startsWith('session.') && f.endsWith('.zstd'));
    if (zst) {
      // 解压用 node 的 zlib（zstd 多帧，简单起见用系统工具？先用 python 不可用）——尝试 @mongodb-js/zstd 不存在
      console.log('zstd file', zst, fs.statSync(path.join(dir, zst)).size);
    }
  }
}
