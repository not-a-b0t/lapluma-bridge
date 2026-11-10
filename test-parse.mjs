import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const yml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
const m = /YMB_API_KEY:\s*(\S+)/.exec(yml)
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json', 'utf8'))
const base = String(cfg.socialV2?.fastReply?.baseUrl || 'https://88api.ai/v1').replace(/\/+$/, '')
const model = String(cfg.socialV2?.fastReply?.model || 'deepseek-v4.1-flash')
const res = await fetch(base + '/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + m[1].trim() },
  body: JSON.stringify({ model, messages: [{ role: 'user', content: '回一句：收到' }], max_tokens: 20, stream: false }),
  signal: AbortSignal.timeout(20000)
})
const raw = await res.text()
console.log('HTTP', res.status, 'ct=', res.headers.get('content-type'), 'first=', raw.slice(0, 60).replace(/\n/g, '\\n'))
let parsed = null
if (raw.trim().startsWith('{')) { try { parsed = JSON.parse(raw) } catch {} }
if (!parsed) { for (const line of raw.split(/\r?\n/)) { const s = line.trim(); if (!s.startsWith('data:')) continue; const p = s.slice(5).trim(); if (!p || p === '[DONE]') continue; try { parsed = JSON.parse(p) } catch {} } }
console.log('parsed content =', JSON.stringify(String(parsed?.choices?.[0]?.message?.content || '').slice(0, 40)))
