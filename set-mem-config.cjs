const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.socialV2 = c.socialV2 || {}
c.socialV2.tools = c.socialV2.tools || {}
c.socialV2.tools.recall = true
c.socialV2.memoryChain = Object.assign(
  { enabled: true, checkMinutes: 5, idleMinutes: 30, maxInputTokens: 60000 },
  c.socialV2.memoryChain || {}
)
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
console.log('config ok', JSON.stringify(c.socialV2.memoryChain), 'tools.recall=', c.socialV2.tools.recall)
