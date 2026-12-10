// B 站视频资料预取：标题/UP/时长/简介/数据 + 3×3 画面九宫格
// 用法：node brief.mjs <BVID 或 bilibili 视频链接>
// 输出：多行文本；若取到画面，最后一行是 FRAME_FILE=<九宫格 png 绝对路径>
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const HEADERS = { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' }
const FFMPEG = process.env.YUMAO_FFMPEG ||
  'C:/Users/Administrator/ffmpeg/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'

function argToBvid(arg) {
  const s = String(arg || '')
  const bv = s.match(/BV[0-9A-Za-z]{10}/)
  return bv ? bv[0] : ''
}

function run(cmd, args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }))
  })
}

async function getJson(url) {
  const headers = { ...HEADERS, Cookie: await ensureCookie() }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const j = await res.json()
  if (j.code !== 0) throw new Error('bili code ' + j.code + ' ' + (j.message || ''))
  return j.data
}

// 云服务器 IP 直连接口会 412（风控），先访问首页拿 buvid3 再带着 cookie 请求
let COOKIE = null
async function ensureCookie() {
  if (COOKIE !== null) return COOKIE
  COOKIE = ''
  try {
    const res = await fetch('https://www.bilibili.com/', { headers: HEADERS, signal: AbortSignal.timeout(12000) })
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : String(res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_]+=)/)
    COOKIE = list.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ')
  } catch { /* 拿不到就用空 cookie，让接口自己报错 */ }
  return COOKIE
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function fmtNum(n) {
  const v = Number(n) || 0
  if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿'
  if (v >= 10000) return (v / 10000).toFixed(1) + '万'
  return String(v)
}

async function download(url, dest) {
  const res = await fetch(url, { headers: { ...HEADERS, Cookie: await ensureCookie() }, signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error('download HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 10000) throw new Error('download too small')
  fs.writeFileSync(dest, buf)
  return buf.length
}

/** 抓 9 帧拼成 3×3 九宫格 */
async function makeGrid(video, durationSec, workdir) {
  const frames = []
  for (let i = 1; i <= 9; i++) {
    const t = Math.max(0.3, (durationSec * i) / 10)
    const out = path.join(workdir, `f${i}.png`)
    const r = await run(FFMPEG, ['-y', '-loglevel', 'error', '-ss', t.toFixed(2), '-i', video,
      '-frames:v', '1', '-vf', 'scale=480:-2', out], 30000)
    if (!r.err && fs.existsSync(out) && fs.statSync(out).size > 1000) frames.push(out)
  }
  if (frames.length < 4) return ''
  const grid = path.join(workdir, 'grid.png')
  const inputs = []
  for (const f of frames) inputs.push('-i', f)
  while (frames.length < 9) { frames.push(frames[frames.length - 1]); inputs.push('-i', frames[frames.length - 1]) }
  const cols = 3, rows = 3
  // 用 concat list + tile 拼九宫格，比 xstack 少一堆坑
  const list = path.join(workdir, 'list.txt')
  fs.writeFileSync(list, frames.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'))
  const r = await run(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
    '-vf', `tile=${cols}x${rows}`, '-frames:v', '1', grid], 60000)
  if (r.err || !fs.existsSync(grid)) return ''
  return grid
}

async function main() {
  const bvid = argToBvid(process.argv[2])
  if (!bvid) { console.log('（没识别出 BV 号）'); return }
  const lines = []
  let video = '', cid = 0, durationSec = 0, title = ''
  try {
    const v = await getJson(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`)
    title = v.title || ''
    durationSec = v.duration || 0
    cid = v.cid || (v.pages && v.pages[0] && v.pages[0].cid) || 0
    lines.push(`标题：${title}`)
    lines.push(`UP：${v.owner?.name || '-'}　时长：${fmtDur(durationSec)}　发布：${(v.pubdate ? new Date(v.pubdate * 1000) : new Date()).toISOString().slice(0, 10)}`)
    const st = v.stat || {}
    lines.push(`数据：播放 ${fmtNum(st.view)}　点赞 ${fmtNum(st.like)}　弹幕 ${fmtNum(st.danmaku)}`)
    if (v.desc && v.desc.trim()) lines.push('简介：' + v.desc.trim().replace(/\s+/g, ' ').slice(0, 220))
    if (v.pages && v.pages.length > 1) lines.push(`分P：共 ${v.pages.length} P，本次取第 1 P`)
  } catch (e) {
    lines.push('（视频信息接口失败：' + e.message + '）')
  }

  // 尝试拿音视频合流 mp4（durl 老接口，直出 mp4）
  // 超过 15 分钟就不下视频了：动辄几百 MB，预取会拖住整轮回复
  if (durationSec > 900) lines.push('（时长超过 15 分钟，只取信息不下视频）')
  try {
    if (cid && durationSec <= 900) {
      const p = await getJson(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&fnval=1&qn=64&fourk=0`)
      const url = p.durl && p.durl[0] && p.durl[0].url
      if (url) {
        const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'bilibrief-'))
        video = path.join(workdir, 'v.mp4')
        await download(url, video)
        const sizeMb = (fs.statSync(video).size / 1048576).toFixed(1)
        const QUALITY = { 16: '360P', 32: '480P', 64: '720P', 74: '720P60', 80: '1080P', 112: '1080P+', 116: '1080P60', 120: '4K' }
        lines.push(`画质：${QUALITY[p.quality] || ('qn' + p.quality)}　文件：${sizeMb} MB`)
        const grid = await makeGrid(video, durationSec, workdir)
        if (grid) {
          lines.push(`（另附 3×3 九宫格画面，按时间顺序：左上→右下，覆盖全片）`)
          console.log(lines.join('\n'))
          console.log('FRAME_FILE=' + grid)
          return
        }
      }
    }
  } catch (e) {
    lines.push('（画面抓取失败：' + e.message + '）')
  }

  console.log(lines.join('\n'))
}

main().catch((e) => {
  console.log('（预取失败：' + (e && e.message ? e.message : String(e)) + '）')
})
