// 极简 OpenAI 兼容网关：给 dsh-qq-zone 的 see_image 提供视觉模型出口。
//
// 为什么不用 dsh-our-free-model：npm 上已标记 retired / no longer maintained，
// 后继 dsh-fish 只有 0.0.1 占位。与其装一个要登录、要配渠道的废弃聚合器，
// 不如直接把这台机器上已有的智谱视觉模型包一层 OpenAI 兼容壳。
//
// 只实现插件真正用到的两个端点：
//   GET  /v1/models            列出可用模型（带 input 字段，插件靠它挑视觉模型）
//   POST /v1/chat/completions  透传（图片以 data URL 传入，智谱接口原生支持）
import http from 'node:http'
import fs from 'node:fs'

const PORT = Number(process.env.OFM_PORT || 8326)
const HOST = process.env.OFM_HOST || '127.0.0.1'

// 从桥接配置里取视觉通道（socialV2.vision.fallback 是智谱 glm-4.1v）
function loadVision() {
  const out = { key: '', base: '', model: '' }
  try {
    const raw = fs.readFileSync('C:/qq-bridge/config.json', 'utf8').replace(/^\uFEFF/, '')
    const j = JSON.parse(raw)
    const vision = j?.socialV2?.vision || {}
    const fb = vision.fallback || {}
    out.key = String(fb.apiKey || vision.apiKey || '').trim()
    out.base = String(fb.baseUrl || vision.baseUrl || '').trim()
    out.model = String(fb.model || vision.model || '').trim()
  } catch {}
  if (process.env.ZHIPU_API_KEY) out.key = String(process.env.ZHIPU_API_KEY).trim()
  if (process.env.ZHIPU_BASE_URL) out.base = String(process.env.ZHIPU_BASE_URL).trim()
  return out
}

const VISION = loadVision()
const UPSTREAM = (VISION.base || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/+$/, '')

// 模型清单：第一个是视觉主力，其余作为兜底
const MODELS = [
  { id: VISION.model || 'glm-4.1v-thinking-flash', input: ['text', 'image'], provider: 'bigmodel' },
  { id: 'glm-4v-plus', input: ['text', 'image'], provider: 'bigmodel' },
]

function loadKey() {
  return VISION.key
}

const KEY = loadKey()
const log = (...a) => console.log(new Date().toISOString(), ...a)

function send(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 32 * 1024 * 1024) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  const path = url.pathname.replace(/\/+$/, '')

  if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
    return send(res, 200, {
      object: 'list',
      data: MODELS.map((m) => ({
        id: m.id,
        object: 'model',
        owned_by: 'zhipu',
        input: m.input,
        architecture: { input_modalities: m.input, output_modalities: ['text'] },
      })),
    })
  }

  if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
    if (!KEY) return send(res, 500, { error: { message: '网关没有拿到智谱 API Key' } })
    let payload
    try { payload = JSON.parse(await readBody(req)) } catch (e) { return send(res, 400, { error: { message: 'JSON 解析失败：' + e.message } }) }
    // 模型名不在清单里就落到主力模型，避免插件指定了别的名字直接 404
    if (!payload.model || !MODELS.some((m) => m.id === payload.model)) payload.model = MODELS[0].id
    payload.stream = false

    const started = Date.now()
    try {
      const up = await fetch(`${UPSTREAM}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120000),
      })
      const text = await up.text()
      log(`chat ${payload.model} HTTP ${up.status} ${Date.now() - started}ms`)
      if (!up.ok) {
        return send(res, up.status, { error: { message: text.slice(0, 400) } })
      }
      let body
      try { body = JSON.parse(text) } catch { return send(res, 502, { error: { message: '上游返回不是 JSON' } }) }
      // 智谱的 thinking 模型会把思维链塞进 content（<think>…</think><answer>…</answer>）。
      // 识图结果要直接给对话模型用，留着思维链只会污染上下文，这里剥掉只留答案。
      const msg = body?.choices?.[0]?.message
      if (msg && typeof msg.content === 'string') {
        let c = msg.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
        const answer = c.match(/<answer>([\s\S]*?)<\/answer>/i)
        if (answer) c = answer[1].trim()
        c = c.replace(/<\/?answer>/gi, '').trim()
        if (!c && typeof msg.reasoning_content === 'string') c = msg.reasoning_content.trim()
        msg.content = c
      }
      return send(res, 200, body)
    } catch (e) {
      log('chat error', e?.message ?? e)
      return send(res, 502, { error: { message: '上游请求失败：' + (e?.message ?? e) } })
    }
  }

  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, upstream: UPSTREAM, models: MODELS.map((m) => m.id), hasKey: Boolean(KEY) })
  return send(res, 404, { error: { message: 'not found' } })
})

server.listen(PORT, HOST, () => log(`OFM gateway on http://${HOST}:${PORT} → ${UPSTREAM} (key ${KEY ? 'ok' : 'MISSING'})`))
