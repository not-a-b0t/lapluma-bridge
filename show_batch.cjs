const fs = require('node:fs');
const j = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json', 'utf8'));
for (const [k, c] of Object.entries(j.conversations)) {
  const b = c.wakeConfig && c.wakeConfig.batchWindowMs;
  console.log(k, 'batch=', b, 'mode=', c.wakeConfig && c.wakeConfig.mode);
}
