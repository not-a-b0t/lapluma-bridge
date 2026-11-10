const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.socialV2 = c.socialV2 || {}
c.socialV2.memoryChain = Object.assign(
  { enabled: true, checkMinutes: 5, idleMinutes: 60, maxInputTokens: 150000, archiveDays: 14 },
  c.socialV2.memoryChain || {},
  { idleMinutes: 60, maxInputTokens: 150000 }
)
c.socialV2.contextSlim = Object.assign(
  { enabled: true, everyHours: 72, maxHistoryTokens: 50000 },
  c.socialV2.contextSlim || {},
  { everyHours: 72 }
)
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
console.log('memoryChain:', JSON.stringify(c.socialV2.memoryChain))
console.log('contextSlim:', JSON.stringify(c.socialV2.contextSlim))
