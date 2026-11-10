// 给 QQ 桥接用的 B 站「视频资料」抓取器（只读）
// 用法: node brief.mjs <BV号或视频链接>
// 输出: 纯文本（标题/时长/字幕/弹幕/热评）；没字幕的视频会额外抽 9 帧拼成九宫格，
//       最后一行输出 FRAME_FILE=<路径>，交给调用方作为图片塞给模型。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const pexec = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CRED_PATH = process.env.BILI_CRED || path.join(__dirname, 'credentials.json')
const FFMPEG_CANDIDATES = [
  process.env.FFMPEG_PATH,
  'C:\\Tools\\ffmpeg\\node_modules\\@ffmpeg-installer\\win32-x64\\ffmpeg.exe',
  'ffmpeg'
]

const MIXIN = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52]
const keyOf = (u) => String(u).split('/').at(-1).split('.')[0]

function signWbi(params, images) {
  const raw = keyOf(images?.img_url ?? '') + keyOf(images?.sub_url ?? '')
  if (raw.length !== 64) throw new Error('WBI key 缺失')
  const key = MIXIN.map((i) => raw[i]).join('').slice(0, 32)
  const values = { ...params, wts: Math.floor(Date.now() / 1000) }
  const query = Object.keys(values).sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(values[k]).replace(/[!'()*]/g, ''))}`)
    .join('&')
  return `${query}&w_rid=${crypto.createHash('md5').update(query + key).digest('hex')}`
}

function loadCookie() {
  try {
    const c = JSON.parse(fs.readFileSync(CRED_PATH, 'utf8'))
    const parts = []
    if (c.sessdata) parts.push('SESSDATA=' + c.sessdata)
    if (c.bili_jct) parts.push('bili_jct=' + c.bili_jct)
    if (c.buvid3) parts.push('buvid3=' + c.buvid3)
    return parts.join('; ')
  } catch { return '' }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const cookie = loadCookie()
const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com/', ...(cookie ? { cookie } : {}) }

async function getJson(url, extraHeaders) {
  const res = await fetch(url, { headers: { ...headers, ...(extraHeaders || {}) }, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return await res.json()
}

export function extractBvid(input) {
  const s = String(input || '')
  const m = s.match(/BV[0-9A-Za-z]{10}/)
  return m ? m[0] : null
}

const trim = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

const fmtCount = (n) => {
  const v = Number(n) || 0
  if (v >= 1e8) return (v / 1e8).toFixed(1) + '亿'
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万'
  return String(v)
}

const fmtDur = (sec) => {
  const s = Math.max(0, Number(sec) || 0)
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}

function ffmpegBin() {
  for (const p of FFMPEG_CANDIDATES) {
    if (!p) continue
    if (p === 'ffmpeg') return p
    if (fs.existsSync(p)) return p
  }
  return null
}

async function buildFramesGrid(bvid, cid, duration, wbi) {
  const ff = ffmpegBin()
  if (!ff) return ''
  if (!duration || duration < 5) return ''
  const q = signWbi({ bvid, cid, qn: 64, fnval: 16, fourk: 1 }, wbi)
  const pu = await getJson('https://api.bilibili.com/x/player/wbi/playurl?' + q)
  const videos = Array.isArray(pu?.data?.dash?.video) ? pu.data.dash.video.slice() : []
  if (!videos.length) return ''
  videos.sort((a, b) => (a.bandwidth || 0) - (b.bandwidth || 0))
  const stream = videos[0]
  const res = await fetch(stream.baseUrl, {
    headers: { ...headers, referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(90000)
  })
  if (!res.ok) return ''
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > 120 * 1024 * 1024) return ''
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-frames-'))
  const src = path.join(dir, 'v.mp4')
  fs.writeFileSync(src, buf)
  const N = 9
  for (let i = 0; i < N; i += 1) {
    const t = Math.min(duration - 1, Math.max(0.5, (duration * (i + 0.5)) / N))
    await pexec(ff, ['-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', 'scale=320:-1', path.join(dir, `f${i}.jpg`)], { timeout: 30000 })
  }
  const grid = path.join(dir, 'grid.jpg')
  await pexec(ff, ['-y', '-i', path.join(dir, 'f%d.jpg'), '-vf', 'tile=3x3', '-frames:v', '1', grid], { timeout: 30000 })
  fs.rmSync(src, { force: true })
  for (let i = 0; i < N; i += 1) fs.rmSync(path.join(dir, `f${i}.jpg`), { force: true })
  return grid
}

function parseDanmaku(xml, limit = 36) {
  const out = []
  const re = /<d p="[^"]*">([^<]+)<\/d>/g
  let m
  while ((m = re.exec(xml)) && out.length < 4000) {
    const t = m[1].trim()
    if (t) out.push(t)
  }
  if (!out.length) return ''
  const step = Math.max(1, Math.floor(out.length / limit))
  const picked = []
  for (let i = 0; i < out.length && picked.length < limit; i += step) picked.push(out[i])
  return picked.join(' / ')
}


async function transcribeAudio(bvid, cid, wbi) {
  const asrUrl = process.env.ASR_URL || 'http://127.0.0.1:19881/asr'
  try {
    const q = signWbi({ bvid, cid, fnval: 16, fourk: 1 }, wbi)
    const play = await getJson('https://api.bilibili.com/x/player/wbi/playurl?' + q)
    const dash = play?.data?.dash
    const audio = dash?.audio?.[0] || dash?.audio?.[1]
    const url = audio?.baseUrl || audio?.base_url || audio?.backupUrl?.[0]
    if (!url) return ''
    const ff = ffmpegBin()
    const tmpIn = path.join(os.tmpdir(), 'bili-asr-' + Date.now() + '.m4s')
    const tmpWav = path.join(os.tmpdir(), 'bili-asr-' + Date.now() + '.wav')
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) })
    if (!res.ok) return ''
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 2048) return ''
    fs.writeFileSync(tmpIn, buf)
    // 最多转写 10 分钟，16k 单声道
    await pexec(ff, ['-y', '-loglevel', 'error', '-i', tmpIn, '-t', '600', '-ac', '1', '-ar', '16000', tmpWav], { timeout: 180000 })
    const wav = fs.readFileSync(tmpWav)
    try { fs.unlinkSync(tmpIn) } catch {}
    try { fs.unlinkSync(tmpWav) } catch {}
    const r = await fetch(asrUrl, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
      signal: AbortSignal.timeout(600000)
    })
    if (!r.ok) return ''
    const j = await r.json().catch(() => null)
    return String(j?.text || '').trim()
  } catch {
    return ''
  }
}

export async function buildBrief(bvid, hint = {}) {
  const lines = []
  const nav = await getJson('https://api.bilibili.com/x/web-interface/nav')
  const wbi = nav?.data?.wbi_img
  if (!wbi) throw new Error('WBI 密钥不可用')

  let cid = 0
  let duration = 0
  let partTitle = ''
  try {
    const pages = await getJson('https://api.bilibili.com/x/player/pagelist?bvid=' + encodeURIComponent(bvid))
    const p0 = pages?.data?.[0]
    cid = Number(p0?.cid) || 0
    duration = Number(p0?.duration) || 0
    partTitle = String(p0?.part || '')
    if (duration) lines.push(`时长：${fmtDur(duration)}`)
  } catch (e) {
    lines.push('分P信息读取失败（' + e.message + '）')
  }

  try {
    const q = signWbi({ bvid }, wbi)
    const view = await getJson('https://api.bilibili.com/x/web-interface/wbi/view?' + q)
    if (view.code === 0 && view.data) {
      const v = view.data
      lines.unshift(`标题：${v.title}`)
      lines.push(`UP：${v.owner?.name ?? '?'}｜播放：${fmtCount(v.stat?.view)}｜点赞：${fmtCount(v.stat?.like)}｜评论：${fmtCount(v.stat?.reply)}`)
      if (v.desc) lines.push(`简介：${trim(v.desc, 260)}`)
      if (Number(v.aid)) hint.aid = Number(v.aid)
      if (Number(v.cid)) cid = Number(v.cid)
      if (Number(v.duration)) duration = Number(v.duration)
    }
  } catch {
    if (partTitle) lines.unshift(`分P标题：${partTitle}`)
  }

  // 字幕
  let subtitleText = ''
  if (cid) {
    try {
      const q = signWbi({ aid: hint.aid ?? 0, cid, bvid }, wbi)
      const player = await getJson('https://api.bilibili.com/x/player/wbi/v2?' + q)
      const subs = player?.data?.subtitle?.subtitles ?? []
      if (subs.length) {
        const pick = subs.find((s) => /ai-zh|zh-CN|zh-Hans/i.test(s.lan)) || subs[0]
        const url = pick.subtitle_url.startsWith('//') ? 'https:' + pick.subtitle_url : pick.subtitle_url
        const j = await getJson(url)
        const body = Array.isArray(j?.body) ? j.body : []
        subtitleText = body.map((x) => String(x.content ?? '').trim()).filter(Boolean).join(' ')
        lines.push(`字幕：${pick.lan_doc || pick.lan}，共 ${body.length} 句`)
      } else {
        lines.push('字幕：无')
      }
    } catch (e) {
      lines.push('字幕：读取失败（' + e.message + '）')
    }
  }
  if (process.env.BILI_FORCE_ASR === '1') subtitleText = ''
  if (subtitleText) lines.push(`字幕节选：${trim(subtitleText, 2600)}`)
  // 没有字幕的视频：下载音频做语音识别（本地 FunASR，经反向隧道）
  if (!subtitleText && cid) {
    const asr = await transcribeAudio(bvid, cid, wbi)
    if (asr) lines.push('语音识别：' + trim(asr, 1800))
    else lines.push('语音识别：失败或为空')
  }

  // 弹幕（没人说话的视频也能提供"观众看到了什么"）
  if (cid) {
    try {
      const res = await fetch(`https://comment.bilibili.com/${cid}.xml`, { headers, signal: AbortSignal.timeout(15000) })
      if (res.ok) {
        const xml = await res.text()
        const dan = parseDanmaku(xml)
        if (dan) lines.push(`弹幕采样：${dan}`)
      }
    } catch { /* 弹幕失败不影响主语料 */ }
  }

  // 没字幕：抽 9 帧拼九宫格，让模型"看画面"
  let frameFile = ''
  if (!subtitleText && cid && duration >= 5) {
    try {
      frameFile = await buildFramesGrid(bvid, cid, duration, wbi)
      if (frameFile) lines.push('画面：九宫格（3×3，按时间顺序，左上→右下）')
    } catch (e) {
      lines.push('画面抽帧失败（' + e.message + '）')
    }
  }

  // 热评（需要 aid；view 被墙时通常拿不到）
  try {
    const aid = hint.aid ?? 0
    if (aid) {
      const r = await getJson(`https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=2&ps=20&pn=1`)
      const reps = (r?.data?.replies ?? []).slice(0, 5)
      if (reps.length) {
        lines.push('热评：')
        for (const x of reps) lines.push(`- ${x.like}赞 ${x.member?.uname ?? '?'}：${trim(x.content?.message, 80)}`)
      }
    }
  } catch { /* 评论失败不影响主语料 */ }

  const text = lines.join('\n')
  return frameFile ? text + `\nFRAME_FILE=${frameFile}` : text
}

if (process.argv[1] && process.argv[1].endsWith('brief.mjs')) {
  const bvid = extractBvid(process.argv[2])
  if (!bvid) { console.log('没有找到 BV 号'); process.exit(2) }
  try {
    console.log(await buildBrief(bvid))
  } catch (e) {
    console.log('B站视频资料读取失败：' + (e?.message ?? e))
    process.exit(1)
  }
}
