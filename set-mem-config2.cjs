const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.socialV2 = c.socialV2 || {}
c.socialV2.tools = c.socialV2.tools || {}
Object.assign(c.socialV2.tools, {
  recall: true,
  sendGroup: false,
  sendPrivate: false,
  status: false,
  listGroups: false,
  groupMembers: false,
  groupHistory: false,
  sendBurst: false,
  feedback: false,
  getMyRecent: false,
  getMessageDetail: false,
  getActiveMembers: false,
  slangQuery: false,
  slangSubmit: false,
  stickerNote: false,
  socialState: false,
  memoryClear: false
})
c.socialV2.memoryChain = Object.assign(
  { enabled: true, checkMinutes: 5, idleMinutes: 30, maxInputTokens: 60000, archiveDays: 14 },
  c.socialV2.memoryChain || {}
)
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
const enabled = Object.entries(c.socialV2.tools).filter(([, v]) => v !== false).map(([k]) => k)
console.log('enabled tools:', enabled.length, enabled.join(','))
console.log('memoryChain:', JSON.stringify(c.socialV2.memoryChain))
