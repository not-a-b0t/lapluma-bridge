const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.socialV2.memoryChain = Object.assign(
  { enabled: true, checkMinutes: 5, idleMinutes: 15, maxInputTokens: 50000, archiveDays: 14 },
  c.socialV2.memoryChain || {},
  { idleMinutes: 15, maxInputTokens: 50000 }
)
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
console.log('memoryChain:', JSON.stringify(c.socialV2.memoryChain))
