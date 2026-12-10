#!/usr/bin/env node
// 羽毛笔的自画像/画图直发工具（跑在服务器上，图在本机 GPU 上生成）
//
// 链路：服务器 → 127.0.0.1:8899（SSH 反向隧道）→ 本机 D:\ai\img 的画图服务
//       → 拿回 base64 → 直接调 SnowLuma 发到 owner 私聊
// 不经过 qq-bridge 的发送接口，也不接受目标参数：只可能发到 config.ownerQQ，
// 避免这个工具被 prompt injection 当成「往任意人发图」的出口。
import fs from 'node:fs'
import readline from 'node:readline'

const CONFIG_PATH = process.env.QQ_BRIDGE_CONFIG || 'C:/Users/Administrator/qq-bridge/config.json'
const IMG_SERVICE = process.env.IMG_SERVICE || 'http://127.0.0.1:8899'
const GEN_TIMEOUT_MS = 1_500_000
const MAX_CAPTION = 200

const log = (...a) => console.error('[selfimage]', ...a)

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
}

async function generate(args = {}) {
  const prompt = String(args.prompt || '').trim()
  if (!prompt) throw new Error('prompt 不能为空')
  const payload = { prompt }
  for (const k of ['negative', 'width', 'height', 'steps', 'seed']) {
    if (args[k] !== undefined && args[k] !== null && args[k] !== '') payload[k] = args[k]
  }
  const res = await fetch(`${IMG_SERVICE}/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(GEN_TIMEOUT_MS),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok || !data.base64) {
    throw new Error(`画图服务失败：${data.error || `HTTP ${res.status}`}`)
  }
  return data
}

async function sendToOwner(imageB64, caption) {
  const cfg = readConfig()
  const owner = String(cfg.ownerQQ ?? '').trim()
  if (!/^\d+$/.test(owner)) throw new Error('config.json 里没有有效的 ownerQQ')
  const segments = [{ type: 'image', data: { file: 'base64://' + imageB64 } }]
  const text = String(caption ?? '').trim().slice(0, MAX_CAPTION)
  if (text) segments.push({ type: 'text', data: { text } })
  const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '')
  const res = await fetch(`${httpUrl}/send_private_msg`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
    },
    body: JSON.stringify({ user_id: Number(owner), message: segments }),
    signal: AbortSignal.timeout(60000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
    throw new Error(`OneBot 发送失败：${body.wording || body.retcode || res.status}`)
  }
  return { owner, messageId: body.data?.message_id ?? null }
}

const TOOLS = [
  {
    name: 'qq_draw',
    description:
      '【这是桥接能力，不是本地工具，可以用】把画图请求转交给主人的电脑执行，画好后直接把图片发到主人的 QQ 私聊。' +
      '你不需要、也不能访问本地文件或命令，调用它跟调用 qq_send_message 一样，只是要等一会儿。' +
      '通常 10~30 秒就能出图（走外接画图 API），慢的时候一到两分钟；调用后可以用 qq_send_message 说一句「在画了」，不要重复调用。' +
      'prompt 必须用英文 danbooru 风格标签（例如 "1girl, silver hair, school uniform, cherry blossoms, upper body, best quality"），中文描述效果很差；' +
      'caption 是图片下方可选的说明文字（中文，≤200 字）。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '英文标签式提示词，越具体越好' },
        caption: { type: 'string', description: '可选，图片下方的说明，最多 200 字' },
        width: { type: 'number', description: '可选，宽（默认 640）' },
        height: { type: 'number', description: '可选，高（默认 896）' },
        steps: { type: 'number', description: '可选，采样步数（默认 18，越少越快）' },
        seed: { type: 'number', description: '可选，随机种子；-1 随机' },
        negative: { type: 'string', description: '可选，负面提示词' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'qq_draw_status',
    description: '查看画图服务是否在线、模型是否已加载（调用 qq_draw 前如果想确认可以用）。',
    inputSchema: { type: 'object', properties: {} },
  },
]

async function callTool(name, args = {}) {
  if (name === 'qq_draw') {
    const t0 = Date.now()
    const img = await generate(args)
    const sent = await sendToOwner(img.base64, args.caption)
    const secs = ((Date.now() - t0) / 1000).toFixed(0)
    log(`drawn ${img.width}x${img.height} seed=${img.seed} in ${img.seconds}s, sent to ${sent.owner}`)
    return (
      `画好并发到主人私聊了。\n` +
      `${img.width}x${img.height} · ${img.steps ? img.steps + " 步 · " : ""}seed ${img.seed} · ${secs}s · ${(img.bytes / 1024).toFixed(0)} KB\n` +
      `本地文件：${img.path}`
    )
  }
  if (name === 'qq_draw_status') {
    const res = await fetch(`${IMG_SERVICE}/health`, { signal: AbortSignal.timeout(10000) })
    const data = await res.json().catch(() => ({}))
    return `画图服务：${res.ok && data.ok ? '在线' : '异常'}　模型：${data.model || '未知'}　已加载：${data.loaded ? '是' : '否（第一次生成要加载）'}`
  }
  throw new Error(`未知工具：${name}`)
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const raw = line.trim()
  if (!raw) return
  let msg
  try { msg = JSON.parse(raw) } catch { return }
  const { id, method, params } = msg
  const reply = (result) => send({ jsonrpc: '2.0', id, result })
  const fail = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } })
  ;(async () => {
    try {
      if (method === 'initialize') {
        reply({
          protocolVersion: params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'selfimage', version: '1.0.0' },
        })
      } else if (method === 'notifications/initialized' || method === 'initialized') {
        // no-op
      } else if (method === 'ping') {
        reply({})
      } else if (method === 'tools/list') {
        reply({ tools: TOOLS })
      } else if (method === 'tools/call') {
        const text = await callTool(params?.name, params?.arguments ?? {})
        reply({ content: [{ type: 'text', text }] })
      } else if (method === 'resources/list' || method === 'prompts/list') {
        reply(method === 'resources/list' ? { resources: [] } : { prompts: [] })
      } else if (id !== undefined) {
        fail(-32601, `method not found: ${method}`)
      }
    } catch (e) {
      log('ERROR', e?.message ?? e)
      if (id !== undefined) fail(-32000, String(e?.message ?? e))
    }
  })()
})

process.on('uncaughtException', (e) => log('uncaught:', e?.message ?? e))
log('ready · img service', IMG_SERVICE)
