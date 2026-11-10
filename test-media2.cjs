const fs = require('fs')

const BASE = 'http://127.0.0.1:3100'
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json', 'utf8'))
const consoleToken = cfg.consoleToken
const sv2 = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json', 'utf8'))

const CASES = [
  { key: 'private:2372525666', messageId: '-388972810', kind: 'video' },
  { key: 'group:745535667', messageId: '-1325191569', kind: 'video' },
]

function tokenOf(key) {
  return ((sv2.conversations || {})[key] || {}).agentToken || ''
}

async function call(path, headers) {
  const t0 = Date.now()
  try {
    const res = await fetch(BASE + path, { headers, signal: AbortSignal.timeout(240000) })
    const text = await res.text()
    return { status: res.status, text, ms: Date.now() - t0 }
  } catch (e) {
    return { status: 0, text: 'ERR ' + e.message, ms: Date.now() - t0 }
  }
}

;(async () => {
  for (const c of CASES) {
    const token = tokenOf(c.key)
    if (!token) { console.log(`\n[${c.key}] NO agent token`); continue }
    const path = `/api/media/${c.kind}?key=${encodeURIComponent(c.key)}&messageId=${encodeURIComponent(c.messageId)}&count=4`
    const r = await call(path, { 'x-agent-token': token, 'x-console-token': consoleToken, 'x-agent-call': '1' }) // exactly what MCP sends
    let summary = r.text.slice(0, 200)
    try {
      const body = JSON.parse(r.text)
      if (Array.isArray(body.frames)) {
        summary = `ok=${body.ok} frames=${body.frames.length} bytes=[${body.frames.map((f) => Math.round((f.data || '').length / 1024) + 'k').join(',')}] via=${body.via}`
      } else {
        summary = JSON.stringify(body).slice(0, 240)
      }
    } catch {}
    console.log(`\n[${c.kind} agent-token-only] ${c.key} ${c.messageId} -> HTTP ${r.status} in ${(r.ms / 1000).toFixed(1)}s`)
    console.log('  ', summary)
  }

  // find one voice message to make sure the audio path still works
  let voice = null
  for (const [key, conv] of Object.entries(sv2.conversations || {})) {
    for (const m of conv.recentMessages || []) {
      for (const item of m.media || []) {
        const file = String(item.file || '')
        const kind = String(item.kind || '')
        if (kind === 'record' || /\.(amr|silk|mp3|wav|ogg|m4a)$/i.test(file)) {
          voice = { key, messageId: m.messageId ?? m.id, token: conv.agentToken }
        }
      }
    }
  }
  if (voice) {
    const path = `/api/media/audio?key=${encodeURIComponent(voice.key)}&messageId=${encodeURIComponent(voice.messageId)}`
    const r = await call(path, { 'x-agent-token': voice.token, 'x-console-token': consoleToken, 'x-agent-call': '1' })
    let summary = r.text.slice(0, 240)
    try { const b = JSON.parse(r.text); summary = 'ok=' + b.ok + ' text=' + JSON.stringify(String(b.text || '').slice(0, 60)) } catch {}
    console.log(`\n[audio] ${voice.key} ${voice.messageId} -> HTTP ${r.status} in ${(r.ms / 1000).toFixed(1)}s`)
    console.log('  ', summary)
  } else {
    console.log('\n[audio] no voice message found')
  }
})()
