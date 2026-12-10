// B 站视频资料预取：私聊里出现 B 站视频链接时，先跑抓取脚本，
// 把字幕/弹幕/九宫格画面拼成素材，交给 QQ 侧的 agent 用自己的口吻总结。
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(__dirname, '..', 'dsh-tools', 'bili-brief', 'brief.mjs')
const CACHE = new Map()
const TTL = 10 * 60 * 1000

const BV_RE = /BV[0-9A-Za-z]{10}/

function findVideo(text) {
  const s = String(text || '')
  const bv = s.match(BV_RE)
  if (bv) return { bvid: bv[0], raw: s }
  const short = s.match(/https?:\/\/(?:b23\.tv|bili2233\.cn)\/[0-9A-Za-z]+/)
  if (short) return { short: short[0], raw: s }
  return null
}

function shareTitle(text) {
  const m = String(text || '').match(/"title"\s*:\s*"([^"]{2,80})"/)
  return m ? m[1] : ''
}

async function resolveShort(url) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
    const loc = res.headers.get('location') || ''
    const m = loc.match(BV_RE)
    return m ? m[0] : ''
  } catch {
    return ''
  }
}

function runBrief(bvid) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, bvid], {
      timeout: 120000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true
    }, (error, stdout) => {
      resolve(error && !stdout ? '' : String(stdout || '').trim())
    })
  })
}

function splitFrame(stdout) {
  const m = stdout.match(/\n?FRAME_FILE=(.+)\s*$/)
  if (!m) return { text: stdout.trim(), image: '' }
  const file = m[1].trim()
  let image = ''
  try {
    image = fs.readFileSync(file).toString('base64')
    fs.rmSync(file, { force: true })
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  } catch { image = '' }
  return { text: stdout.replace(m[0], '').trim(), image }
}

// 每轮注入过的会话，避免"回看最近消息"这条兜底在 10 分钟里反复刷同一份素材
const LAST_FALLBACK = new WeakMap()
const FALLBACK_WINDOW_MS = 10 * 60 * 1000   // 回看窗口
const FALLBACK_COOLDOWN_MS = 3 * 60 * 1000  // 同一会话的最短重发间隔

function collectTexts(state) {
  const out = []
  const push = (m) => {
    if (!m || m.isSelf || m.biliBrief) return
    const t = typeof m.text === 'string' && m.text ? m.text : (typeof m.plain === 'string' ? m.plain : '')
    if (t) out.push(t)
  }
  if (Array.isArray(state?.unread)) state.unread.forEach(push)
  return out
}

/**
 * 未读里找不到链接时的兜底：回看该会话最近 10 分钟的消息。
 *
 * 为什么需要：卡片/链接经常在上一轮就被标成已读（比如那一轮她因为静默没开口），
 * 等对方再 @ 一句「这个是什么」时，未读里只剩那句 @，素材已经不在上下文里，
 * 她只能回「链接打不开」。实测 2026-11-13 09:31 的卡片就是这么丢的。
 */
function collectRecentTexts(state) {
  const out = []
  if (!Array.isArray(state?.recentMessages)) return out
  const now = Date.now()
  for (const m of state.recentMessages.slice(-20)) {
    if (!m || m.isSelf || m.biliBrief) continue
    if (now - Number(m.time || 0) > FALLBACK_WINDOW_MS) continue
    const t = typeof m.text === 'string' && m.text ? m.text : (typeof m.plain === 'string' ? m.plain : '')
    if (t) out.push(t)
  }
  return out
}

export async function buildBiliBriefBlock(state) {
  let texts = collectTexts(state)
  let usedFallback = false
  let found = null
  let titleHint = ''
  const scan = (list) => {
    for (const t of list) {
      const f = findVideo(t)
      if (f) { titleHint = shareTitle(t); return f }
    }
    return null
  }
  found = scan(texts)
  if (!found) {
    // 未读里没有 → 看最近 10 分钟。
    // 冷却只挡「被动唤醒」：对方明确 @ / 点名问「这个是什么」时，必须再给一次素材，
    // 否则就会出现「刚预取过 → 3 分钟内 @ 一次 → 拿不到 → 回『只看到一串字母』」。
    const lastUnread = Array.isArray(state?.unread) ? state.unread.slice(-1)[0] : null
    const lastText = String(lastUnread?.text || lastUnread?.plain || '')
    const direct = /@|羽毛笔|羽毛筆/.test(lastText)
    const last = LAST_FALLBACK.get(state) || 0
    if (!direct && Date.now() - last < FALLBACK_COOLDOWN_MS) return null
    const recent = collectRecentTexts(state)
    if (!recent.length) return null
    found = scan(recent)
    if (found) usedFallback = true
  }
  if (!found) return null
  if (usedFallback) LAST_FALLBACK.set(state, Date.now())
  let bvid = found.bvid
  if (!bvid && found.short) bvid = await resolveShort(found.short)

  let body = ''
  let image = ''
  if (bvid) {
    const hit = CACHE.get(bvid)
    if (hit && Date.now() - hit.at < TTL) { body = hit.text; image = hit.image }
    else {
      const raw = await runBrief(bvid)
      if (raw) {
        const parsed = splitFrame(raw)
        body = parsed.text
        image = parsed.image
        CACHE.set(bvid, { at: Date.now(), text: body, image })
      }
    }
  }

  const head = [`【B站视频资料｜系统预取】${bvid ? 'BV ' + bvid : '（短链没解析出 BV）'}`]
  if (titleHint) head.push(`分享卡片标题：${titleHint}`)
  if (!body) {
    return {
      text: [...head,
        '（没能取到字幕/画面：可能没字幕、链接解析失败或 B 站限流）',
        '',
        '【怎么用】对方让你看这个视频时，不要编内容；可以直说没看清、只看到标题，或者请他给个文字简介/换个链接。'
      ].join('\n'),
      image: ''
    }
  }

  const hasSubs = body.includes('字幕节选')
  const hasFrames = Boolean(image)
  const instruction = hasSubs
    ? [
        '【怎么用】上面是系统替你提前取好的视频素材，供你理解视频内容，不是让你复述。',
        '有人让你看/总结这个视频时：只回 1 条，不超过 60 字，说清它讲了什么、对他有什么用；不要拆成多条分开发。',
        '不要贴字幕原文，不要说“资料显示/系统预取”，不要提素材来源。'
      ]
    : hasFrames
      ? [
          '【怎么用】这个视频没有字幕，但附了一张 3×3 九宫格画面（按时间顺序：左上→右下），加上上面的弹幕采样，你大概能看出它在做什么。',
          '用你自己的口吻只回 1 条：说你看到了什么、大概在讲什么；不要拆成多条；不确定的地方就说不确定，不要编具体台词或数值。',
          '不要说“资料显示/系统预取”，不要提素材来源。'
        ]
      : [
          '【怎么用】这份素材里没有字幕也没有画面，能确定的只有标题/时长这类信息，不要编视频内容。',
          '可以按你看到的这些只说一句（同样只发 1 条），或者直说没看太清、让对方给个文字简介。'
        ]

  return { text: [...head, body, '', ...instruction].join('\n'), image }
}
