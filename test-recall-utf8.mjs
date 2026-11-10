import fs from 'node:fs'
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json','utf8'))
const sv2 = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json','utf8'))
const key='private:2372525666'
const token=sv2.conversations[key].agentToken
const q=encodeURIComponent('表情包')
const res = await fetch(`http://127.0.0.1:3100/api/socialV2/recall?key=${encodeURIComponent(key)}&q=${q}&limit=3`, {
  headers: { 'x-console-token': cfg.consoleToken, 'x-agent-token': token, 'x-agent-call': '1' }
})
const j = await res.json()
console.log('HTTP', res.status, 'count=', j.count)
for (const it of (j.items||[])) console.log(' -', it.is_self ? '我' : it.sender, ':', String(it.text).slice(0,50))
