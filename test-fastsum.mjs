// 直接测快速模型通道：读 .credentials.yaml 里的 YMB_API_KEY，发一个小请求
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const yml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
const m = /YMB_API_KEY:\s*(\S+)/.exec(yml)
console.log('key found:', !!m, m ? m[1].slice(0, 6) + '...' : '')
if (!m) process.exit(0)
const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/config.json', 'utf8'))
const base = String(cfg.socialV2?.fastReply?.baseUrl || 'https://88api.ai/v1').replace(/\/+$/, '')
const model = String(cfg.socialV2?.fastReply?.model || 'deepseek-v4.1-flash')
console.log('base:', base, 'model:', model)
const res = await fetch(base + '/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + m[1].trim() },
  body: JSON.stringify({
    model,
    messages: [
      { role: 'system', content: '你是一个记忆整理器，只输出摘要正文，不要任何前缀。' },
      { role: 'user', content: '把这段聊天压缩成不超过 150 字的摘要：\n阿明：今晚去买冰块\n羽毛笔：好，六点叫你\n阿明：别忘了\n羽毛笔：记着了' }
    ],
    temperature: 0.3,
    max_tokens: 300
  }),
  signal: AbortSignal.timeout(30000)
})
console.log('HTTP', res.status)
const text = await res.text()
console.log('body:', text.slice(0, 600))
