const fs = require('fs')
const p = 'C:/qq-bridge/config.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
const tools = c.socialV2.tools
// 恢复上次裁掉的 16 个工具：删掉显式 false，让默认值（true）生效
const restore = [
  'sendGroup', 'sendPrivate', 'status', 'listGroups', 'groupMembers', 'groupHistory',
  'sendBurst', 'feedback', 'getMyRecent', 'getMessageDetail', 'getActiveMembers',
  'slangQuery', 'slangSubmit', 'stickerNote', 'socialState', 'memoryClear'
]
const restored = []
for (const k of restore) {
  if (tools[k] === false) { delete tools[k]; restored.push(k) }
}
tools.recall = true
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n', 'utf8')
const off = Object.entries(tools).filter(([, v]) => v === false).map(([k]) => k)
const on = Object.entries(tools).filter(([, v]) => v !== false).map(([k]) => k)
console.log('restored:', restored.length, restored.join(','))
console.log('still off:', off.join(','))
console.log('enabled:', on.length)
