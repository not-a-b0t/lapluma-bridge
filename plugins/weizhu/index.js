// 卫戍协议助手 —— 独立插件
//
// 对外只暴露 { enabled, handle, store, pollOnce }。bridge.js 在消息入口调一次 handle：
// 返回 true 表示这条消息已被接走，不用再进模型。
//
// 移除方式：config.json 里 weizhu.enabled=false（功能静默）；或删掉本目录 + bridge 里那几行。
//
// 2026-11-20 补齐（对齐原 astrbot 插件）：
//   · 命令：帮助/绑定/解绑/状态/推送/查询(统计)/战绩[N]/对局[N]/最近[N]/用户/查/查统计
//   · 自动播报：每 5 分钟轮询所有绑定，新对局推回绑定时的会话；同局多人合并成组队战报
//   · 推送开关（每人一份）、凭证失效主动提醒一次
//   · 赛季卡带常用盟约与最近对局；单局卡带分队与盟约；战绩列表出图
//   · 管理员可查他人

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { qrStart, qrPoll, qrFinish, fetchAll, listBinding, playerInfo, SklandAuthError } from './skland.js'
import { matchCard, seasonCard, listCard, multiMatchCard, textBrief, textStats, textRecent } from './render.js'
import { createStore } from './store.js'

// 假想敌编号 → 名字。真名不是全部确认过，认不出来的原样显示编号。
const BOSS = {
  boss_1: '假想敌：胄', boss_2: '假想敌：铳', boss_3: '假想敌：管',
  boss_4: '盐风主教昆图斯', boss_5: '卢西恩“猩红血钻”', boss_6: '阿利斯泰尔，帝国余晖',
  boss_7: '“萨米的意志”', boss_8: '假想敌：胄（深）', boss_9: '假想敌：铳（深）', boss_10: '假想敌：管（深）',
  boss_11: '假想敌：械', boss_12: '假想敌：茧', boss_13: '假想敌：鳍',
  boss_14: '假想敌：械（深）', boss_15: '假想敌：茧（深）', boss_16: '假想敌：鳍（深）', boss_17: '矩兽',
}

const bossName = (id) => BOSS[id] || String(id)

const HELP = [
  '卫戍协议助手 · 使用说明',
  '',
  '【绑定】',
  '卫戍绑定 —— 扫码绑定森空岛，只能绑自己的号',
  '卫戍状态 —— 绑定信息 / 播报开关 / 上次播报',
  '卫戍解绑 —— 解除绑定',
  '',
  '【查战绩】',
  '卫戍查询 —— 本赛季统计图',
  '卫戍战绩 [N] —— 最近 N 场列表图，默认 10，最多 20',
  '卫戍对局 [N] —— 第 N 近的单局详情，默认 1',
  '卫戍最近 [N] —— 文字版列表，默认 5，最多 20',
  '',
  '【自动播报】',
  '卫戍推送 开 / 关 —— 新对局自动发到当前会话，每 5 分钟查一次',
  '',
  '【小技巧】',
  '查询后面加「文字」只发文字不发图',
  '卫戍 5 等于 卫戍战绩 5',
  '',
  '【管理员】',
  '卫戍用户 —— 列出所有绑定的人',
  '卫戍查 <昵称|UID> [N] —— 看别人的战绩',
  '卫戍查统计 <昵称> —— 看别人的赛季统计',
].join('\n')

// 文案优先读同目录 help.txt：以后调说明只改这个文件，不必重启 bridge。
const HELP_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'help.txt')
let helpCache = { at: 0, text: '' }

function helpText() {
  const now = Date.now()
  if (helpCache.text && now - helpCache.at < 5000) return helpCache.text
  try {
    const t = fs.readFileSync(HELP_FILE, 'utf8').trim()
    if (t) {
      helpCache = { at: now, text: t }
      return t
    }
  } catch { /* 没有 help.txt 就用内置那份 */ }
  return HELP
}

// 子命令表：长的排前面，避免「查」抢走「查统计」
const SUBS = [
  ['查统计', 'adminStats'], ['查战绩', 'adminLookup'], ['看统计', 'adminStats'], ['统计别人', 'adminStats'],
  ['绑定用户', 'adminUsers'], ['用户列表', 'adminUsers'],
  ['帮助', 'help'], ['绑定', 'bind'], ['解绑', 'unbind'], ['状态', 'status'], ['推送', 'push'],
  ['查询', 'stats'], ['统计', 'stats'], ['战绩', 'history'], ['对局', 'match'], ['记录', 'recent'],
  ['最近', 'recent'], ['用户', 'adminUsers'], ['列表', 'history'], ['查', 'adminLookup'],
  ['help', 'help'], ['bind', 'bind'], ['unbind', 'unbind'], ['info', 'status'], ['push', 'push'],
  ['stats', 'stats'], ['history', 'history'], ['match', 'match'], ['detail', 'match'], ['recent', 'recent'],
]

const MODE = { LOCAL: '教学模式', SINGLE: '单人模拟', MULTI: '协同模拟' }
const DIFF = { TRAINING: '入门协议', FUNNY: '标准模拟', NORMAL: '险境模拟', HARD: '绝境模拟', ABYSS: '终极模拟' }

const POLL_MS = 300 * 1000        // 轮询间隔（下限 120s）
const MAX_PUSH_PER_ROUND = 3      // 每轮最多补播几条
const FETCH_GAP_MS = 1200         // 轮询时每人之间歇一下

function cleanText(s) {
  return String(s || '')
    .replace(/\[CQ:at,qq=\d+\]/g, '')
    .replace(/^[\s\u2005]*@[^\s@]{1,32}\s*/u, '')
    .trim()
}

function fmtTime(ts) {
  if (!ts) return ''
  return new Date(Number(ts) * 1000)
    .toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .replace(/\//g, '-')
}

function gameTs(r) {
  return Number((r && (r.gameEndTs || r.gameStartTs)) || 0)
}

function oneLine(r) {
  const bits = [r.completeState ? '通关' : '没通关']
  const mode = MODE[r.modeType] || r.modeType || ''
  const diff = r.modeType === 'LOCAL' ? '' : (DIFF[r.modeDifficulty] || r.modeDifficulty || '')
  if (mode) bits.push(mode)
  if (diff) bits.push(diff)
  const a = Number(r.gameStartTs || 0)
  const b = Number(r.gameEndTs || 0)
  if (a && b && b > a) bits.push(Math.round((b - a) / 60) + ' 分钟')
  const d = Number(r.trophyAfter || 0) - Number(r.trophyBefore || 0)
  if (d) bits.push('奖杯 ' + (d > 0 ? '+' : '') + d)
  return bits.join(' · ')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// 从 SVG 里取宽高，省得每张卡都手写尺寸
function svgSize(svg, defW, defH) {
  const m = /^\s*<svg[^>]*width="(\d+)"[^>]*height="(\d+)"/.exec(svg)
  if (m) return { width: Number(m[1]), height: Number(m[2]) }
  return { width: defW || 760, height: defH || 900 }
}

// 解析：去掉「卫戍/卫戍协议/卫戍助手」前缀，再对子命令表
function parseCommand(t) {
  const pre = /^[/／]?\s*卫戍(?:协议)?(?:助手)?/.exec(t)
  if (!pre) return null
  let rest = t.slice(pre[0].length).replace(/^[，,、:：\s]+/, '')
  // 只发「卫戍」「卫戍？」这种空尾巴 → 一行引导，不把整份说明糊到群里
  if (!rest || /^[？?！!。.…~～\s]*$/.test(rest)) return { sub: 'hint', tail: '' }

  const lower = rest.toLowerCase()
  let out = null
  for (const pair of SUBS) {
    const word = pair[0]
    if (lower.startsWith(word.toLowerCase())) {
      out = { sub: pair[1], tail: rest.slice(word.length) }
      break
    }
  }
  // 「卫戍 5」这种只给数字的，按战绩列表处理
  if (!out && /^\s*\d{1,2}\s*$/.test(rest)) out = { sub: 'history', tail: rest }
  if (!out) return null
  // 除管理员命令外，尾巴里不许有别的内容 —— 否则「卫戍战绩怎么样」会被误拦
  if (out.sub !== 'adminLookup' && out.sub !== 'adminStats' && out.sub !== 'adminUsers') {
    let rest = out.tail.replace(/文字版|文字|简报|text/gi, '')
    if (out.sub === 'push') rest = rest.replace(/开启|关闭|开|关|on|off|true|false/gi, '')
    const leftover = rest.replace(/\d+/g, '').replace(/[\s，,、:：]/g, '')
    if (leftover) return null
  }
  return out
}

function readTail(tail) {
  let s = String(tail || '')
  const wantText = /文字|文字版|简报|text/i.test(s)
  s = s.replace(/文字版|文字|简报|text/gi, ' ')
  const nums = s.match(/\d+/g) || []
  let num = 0
  let target = ''
  if (nums.length) {
    const first = nums[0]
    // 5 位以上视为 UID 目标，否则视为场次/序号
    if (first.length >= 5) target = first
    else num = Number(first)
    s = s.replace(first, ' ')
  }
  target = target || s.replace(/[，,、:：]/g, ' ').trim()
  return { wantText, num, target }
}

function adminSet(cfg) {
  const raw = []
  const w = (cfg && cfg.weizhu) || {}
  const push = (v) => {
    if (v == null) return
    if (Array.isArray(v)) raw.push(...v)
    else raw.push(v)
  }
  push(w.adminQQ)
  push(w.adminIds)
  push(cfg && cfg.ownerQQ)
  push(cfg && cfg.admins)
  return new Set(raw.map((x) => String(x).trim()).filter(Boolean))
}

export function createWeizhu({ root, log = () => { }, sendMedia, sendText, getConfig }) {
  const store = createStore(root)
  let cachedCfg = null
  let ownAt = 0
  let ownCfg = null

  // bridge 没给 getConfig 时（刚重启、群里还没人说话）自己读一次 config.json，
  // 只为知道 weizhu.enabled 和管理员，不然自动播报要等第一条消息才开始。
  function ownConfig() {
    const now = Date.now()
    if (ownCfg && now - ownAt < 30000) return ownCfg
    try {
      ownCfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'))
    } catch (e) {
      ownCfg = null
    }
    ownAt = now
    return ownCfg
  }

  const cfgNow = () => cachedCfg || (getConfig ? getConfig() : null) || ownConfig()
  const pending = new Map() // qq -> { scanId, at, timer }
  const lastQuery = new Map() // qq -> 上次查询时间戳（限流用）
  let svgRenderPromise = null
  let polling = false
  let pollTimer = null

  // 每 8 秒最多查一次，避免群里连点刷接口
  function queryCooling(key, qq) {
    const now = Date.now()
    const prev = lastQuery.get(qq) || 0
    const wait = 8000 - (now - prev)
    if (wait > 0) return Math.ceil(wait / 1000)
    lastQuery.set(qq, now)
    return 0
  }

  function enabled(cfg) {
    return !!(cfg && cfg.weizhu && cfg.weizhu.enabled === true)
  }

  // 复用 bridge 自己的 SVG 渲染器：plugins/weizhu → ../../src/svg-render.js
  function loadRenderer() {
    if (!svgRenderPromise) {
      const file = path.join(root, 'src', 'svg-render.js')
      svgRenderPromise = import(pathToFileURL(file).href).catch((e) => {
        svgRenderPromise = null
        throw new Error('加载 svg-render.js 失败：' + (e && e.message ? e.message : e))
      })
    }
    return svgRenderPromise
  }

  async function sendSvg(key, svg, label) {
    const mod = await loadRenderer()
    if (typeof mod.renderSvgPng !== 'function') throw new Error('svg-render.js 没有导出 renderSvgPng')
    const size = svgSize(svg, 760, 900)
    const out = await mod.renderSvgPng(svg, { label: label || 'weizhu', width: size.width, height: size.height })
    const png = out && out.png ? out.png : out
    if (!Buffer.isBuffer(png) || !png.length) throw new Error('渲染结果为空')
    await sendMedia(key, png, { kind: 'image', mime: 'image/png', caption: '' })
    return png.length
  }

  // ── 绑定 ────────────────────────────────────────────────────────

  // 绑定后先记一次基线，这样第一轮轮询就能识别新对局（失败就留给轮询补）
  async function setBaseline(qq) {
    try {
      const data = await fetchAll(store, qq)
      const recs = data.records || []
      if (!recs.length) return
      const maxTs = Math.max.apply(null, recs.map(gameTs))
      store.patch(qq, { lastSeason: data.seasonId, lastTs: maxTs })
    } catch (e) {
      log('[weizhu] 基线记录失败 qq=' + qq + '：' + (e && e.message ? e.message : e))
    }
  }

  async function startBind(key, qq, nickname) {
    const old = pending.get(qq)
    if (old && Date.now() - old.at < 110000) {
      await sendText(key, '上一个码还在有效期，直接扫那个就行')
      return true
    }
    if (old) {
      clearTimeout(old.timer)
      pending.delete(qq)
    }

    const { scanId, qrContent } = await qrStart()
    let png = null
    try {
      const { default: QRCode } = await import('qrcode')
      png = await QRCode.toBuffer(qrContent, { type: 'png', width: 560, margin: 1, errorCorrectionLevel: 'M' })
    } catch (e) {
      log('[weizhu] 二维码生成失败（qrcode 依赖缺失？）：' + (e && e.message ? e.message : e))
    }
    if (Buffer.isBuffer(png) && png.length) {
      await sendMedia(key, png, { kind: 'image', mime: 'image/png', caption: '' })
      await sendText(key, '森空岛 App 扫这个码，两分钟内有效。只有你自己能绑自己的号。')
    } else {
      await sendText(key, '二维码没生成出来，直接点这个链接在森空岛里确认：\n' + qrContent + '\n两分钟内有效，只有你自己能绑自己的号。')
    }

    const rec = { scanId, at: Date.now(), timer: null }
    let tries = 0
    const finish = (text) => {
      pending.delete(qq)
      sendText(key, text).catch(() => { })
    }
    const tick = async () => {
      tries += 1
      try {
        const r = await qrPoll(scanId)
        if (r.state === 'scanned') {
          const auth = await qrFinish(r.scanCode)
          let role = null
          try {
            const roles = await listBinding(auth)
            role = roles[0] || null
          } catch (e) {
            log('[weizhu] 查角色失败：' + (e && e.message ? e.message : e))
          }
          const prev = store.get(qq) || {}
          store.set(qq, {
            ...prev,
            cred: auth.cred,
            token: auth.token,
            uid: (role && role.uid) || '',
            nickname: (role && role.nickname) || nickname || '',
            channel: (role && role.channel) || '',
            boundAt: Date.now(),
            scene: key,                 // 播报发回这里
            pushEnabled: prev.pushEnabled !== false,
            invalidNotified: false,
            lastSeason: '',
            lastTs: 0,
          })
          log('[weizhu] 绑定成功 qq=' + qq + ' uid=' + ((role && role.uid) || '?'))
          finish('绑上了' + (role && role.nickname ? '，' + role.nickname + ' 这个号' : '') + '。发「卫戍战绩」试试。')
          setBaseline(qq).catch(() => { })
          return
        }
        if (r.state === 'expired' || tries > 55) {
          finish('码过期了，再发一次「卫戍绑定」')
          return
        }
      } catch (e) {
        log('[weizhu] 轮询异常：' + (e && e.message ? e.message : e))
        if (tries > 3) { finish('扫码没成功，等下再发一次「卫戍绑定」'); return }
      }
      if (!pending.has(qq)) return
      rec.timer = setTimeout(tick, 2200)
      pending.set(qq, rec)
    }
    rec.timer = setTimeout(tick, 2200)
    pending.set(qq, rec)
    return true
  }

  // ── 取数 ────────────────────────────────────────────────────────

  async function loadByQq(key, qq, failHint) {
    const bind = store.get(qq)
    if (!bind || !bind.cred) {
      if (failHint) await sendText(key, '还没绑森空岛。发「卫戍绑定」，我发个码给你扫。')
      return null
    }
    try {
      return await fetchAll(store, qq)
    } catch (e) {
      const msg = String((e && e.message) || e)
      log('[weizhu] 查询失败 qq=' + qq + '：' + msg)
      if (e instanceof SklandAuthError || (e && e.auth)) {
        if (failHint) await sendText(key, '绑定失效了，重新发「卫戍绑定」扫一次。')
      } else if (/没有明日方舟角色/.test(msg)) {
        if (failHint) await sendText(key, '这个森空岛号下面没找到明日方舟角色。')
      } else if (failHint) {
        await sendText(key, '没查到：' + msg.slice(0, 80))
      }
      return null
    }
  }

  // 图后面跟一行摘要，别把整段文字都发一遍
  function sumLine(records, nickname) {
    const n = records.length
    const wins = records.filter((r) => r.completeState).length
    const trophy = n ? Math.max.apply(null, records.map((r) => Number(r.trophyAfter || 0)).concat([0])) : 0
    return (nickname ? nickname + ' · ' : '') + '共 ' + n + ' 场 · 通关 ' + wins + '（' + (n ? Math.round((wins / n) * 100) : 0) + '%）· 最高奖杯 ' + trophy
  }

  function playerOf(data, bind) {
    return {
      uid: (data && data.role && data.role.uid) || (bind && bind.uid) || '',
      nickname: (data && data.role && data.role.nickname) || (bind && bind.nickname) || '',
      channel: (data && data.role && data.role.channel) || (bind && bind.channel) || '',
    }
  }

  // ── 头像（可选，失败就当没有）────────────────────────────────────

  const avatarCache = new Map()

  async function avatarUri(data, uid) {
    if (!uid) return ''
    const hit = avatarCache.get(uid)
    if (hit && Date.now() - hit.at < 600000) return hit.uri
    let uri = ''
    try {
      const info = await playerInfo(data.auth, uid)
      const url = info && info.avatarUrl
      if (url && /^https:\/\//i.test(url)) {
        const res = await fetch(url, { signal: AbortSignal.timeout(4000) })
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer())
          const ct = String(res.headers.get('content-type') || '').toLowerCase()
          const mime = ct.indexOf('jpe') >= 0 ? 'image/jpeg' : 'image/png'
          if (buf.length > 200 && buf.length <= 60000) uri = 'data:' + mime + ';base64,' + buf.toString('base64')
        }
      }
    } catch (e) {
      log('[weizhu] 头像取不到 uid=' + uid + '：' + (e && e.message ? e.message : e))
    }
    avatarCache.set(uid, { at: Date.now(), uri })
    return uri
  }

  async function avatarOf(data, uid) {
    const c = cfgNow()
    if (c && c.weizhu && c.weizhu.avatar === false) return ''
    if (!data || !data.auth) return ''
    return avatarUri(data, uid)
  }

  // ── 查询实现 ────────────────────────────────────────────────────

  async function sendStats(key, data, bind, wantText) {
    const records = data.records
    const player = playerOf(data, bind)
    if (wantText) {
      await sendText(key, textStats(records, { nickname: player.nickname, resource: data.resource, seasonId: data.seasonId }))
      return
    }
    const base = { nickname: player.nickname, seasonId: data.seasonId, resource: data.resource }
    const avatar = await avatarOf(data, player.uid)
    if (avatar) {
      try {
        await sendSvg(key, seasonCard(records, Object.assign({}, base, { avatar })), 'weizhu-season')
        await sendText(key, sumLine(records, player.nickname))
        return
      } catch (e) {
        log('[weizhu] 赛季图（带头像）失败：' + (e && e.message ? e.message : e))
      }
    }
    try {
      await sendSvg(key, seasonCard(records, base), 'weizhu-season')
      await sendText(key, sumLine(records, player.nickname))
    } catch (e) {
      log('[weizhu] 赛季图渲染失败：' + (e && e.message ? e.message : e))
      await sendText(key, textStats(records, { nickname: player.nickname, resource: data.resource, seasonId: data.seasonId }))
    }
  }

  async function sendMatch(key, data, bind, index, wantText) {
    const sorted = data.records.slice().sort((a, b) => Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0))
    const idx = Math.max(1, Number(index || 1))
    if (idx > sorted.length) {
      await sendText(key, '只有 ' + sorted.length + ' 局战绩')
      return
    }
    const record = sorted[idx - 1]
    const player = playerOf(data, bind)
    const opts = { seasonId: data.seasonId, bossName, resource: data.resource, player }
    if (wantText) {
      await sendText(key, textBrief(record, opts))
      return
    }
    const avatar = await avatarOf(data, player.uid)
    if (avatar) {
      try {
        await sendSvg(key, matchCard(record, Object.assign({}, opts, { avatar })), 'weizhu-match')
        await sendText(key, '第 ' + idx + ' 近 · ' + oneLine(record))
        return
      } catch (e) {
        log('[weizhu] 战报图（带头像）失败：' + (e && e.message ? e.message : e))
      }
    }
    try {
      await sendSvg(key, matchCard(record, opts), 'weizhu-match')
      await sendText(key, '第 ' + idx + ' 近 · ' + oneLine(record))
    } catch (e) {
      log('[weizhu] 战报图渲染失败：' + (e && e.message ? e.message : e))
      await sendText(key, textBrief(record, opts))
    }
  }

  async function sendList(key, data, bind, limit, wantText) {
    const n = Math.min(20, Math.max(1, Number(limit || 10)))
    const records = data.records
    if (n === 1) return sendMatch(key, data, bind, 1, wantText)
    const player = playerOf(data, bind)
    if (wantText) {
      await sendText(key, textRecent(records, { limit: n, seasonId: data.seasonId, nickname: player.nickname }))
      return
    }
    try {
      const svg = listCard(records, { limit: n, nickname: player.nickname, seasonId: data.seasonId })
      await sendSvg(key, svg, 'weizhu-list')
      await sendText(key, '看单局详情：卫戍对局 <序号>（1 = 最近一局）')
    } catch (e) {
      log('[weizhu] 列表图渲染失败：' + (e && e.message ? e.message : e))
      await sendText(key, textRecent(records, { limit: n, seasonId: data.seasonId, nickname: player.nickname }))
    }
  }

  async function doSelfQuery(key, qq, sub, num, wantText) {
    const wait = queryCooling(key, qq)
    if (wait) {
      await sendText(key, '查得有点快，' + wait + ' 秒后再试。')
      return true
    }
    const data = await loadByQq(key, qq, true)
    if (!data) return true
    if (!data.records.length) {
      await sendText(key, '这个赛季还没打过。')
      return true
    }
    if (sub === 'stats') { await sendStats(key, data, store.get(qq), wantText); return true }
    if (sub === 'match') { await sendMatch(key, data, store.get(qq), num || 1, wantText); return true }
    if (sub === 'recent') {
      const n = Math.min(20, Math.max(1, Number(num || 5)))
      await sendText(key, textRecent(data.records, { limit: n, seasonId: data.seasonId, nickname: playerOf(data, store.get(qq)).nickname }))
      return true
    }
    await sendList(key, data, store.get(qq), num || 10, wantText)
    return true
  }

  // ── 管理员 ──────────────────────────────────────────────────────

  function resolveBoundUser(target) {
    const all = store.list()
    const t = String(target || '').trim()
    if (!t) return null
    let hit = all.find((b) => b.qq === t || String(b.uid || '') === t || String(b.nickname || '') === t)
    if (hit) return hit
    hit = all.find((b) => {
      const nick = String(b.nickname || '')
      const uid = String(b.uid || '')
      return (nick && (nick.indexOf(t) >= 0 || nick.split('#')[0] === t)) || (uid && uid.indexOf(t) >= 0)
    })
    return hit || null
  }

  function userListText() {
    const all = store.list()
    if (!all.length) return '（还没有人绑定）'
    return all.map((b) => '· ' + (b.nickname || '未知') + '  UID:' + (b.uid || '?') + '  QQ:' + b.qq + (b.pushEnabled === false ? '（播报关）' : '')).join('\n')
  }

  async function adminLookup(key, target, limit, wantText) {
    if (!target) {
      await sendText(key, '用法：卫戍查 <昵称|UID> [场数]\n已绑定：\n' + userListText())
      return true
    }
    const bind = resolveBoundUser(target)
    if (!bind) {
      await sendText(key, '没找到用户：' + target + '\n已绑定：\n' + userListText())
      return true
    }
    await sendText(key, '正在查 ' + (bind.nickname || bind.uid) + ' 的战绩…')
    const data = await loadByQq(key, bind.qq, false)
    if (!data) {
      await sendText(key, (bind.nickname || bind.uid) + ' 的数据没拉到（可能是凭证失效，需要他重新绑定）。')
      return true
    }
    if (!data.records.length) {
      await sendText(key, (bind.nickname || bind.uid) + ' 本赛季还没有战绩。')
      return true
    }
    const n = Math.min(50, Math.max(1, Number(limit || 20)))
    const player = playerOf(data, bind)
    if (wantText) {
      await sendText(key, textRecent(data.records, { limit: n, seasonId: data.seasonId, nickname: player.nickname }))
    } else {
      try {
        const svg = listCard(data.records, { limit: n, nickname: player.nickname, seasonId: data.seasonId })
        await sendSvg(key, svg, 'weizhu-admin-list')
      } catch (e) {
        log('[weizhu] 管理员列表图失败：' + (e && e.message ? e.message : e))
        await sendText(key, textRecent(data.records, { limit: n, seasonId: data.seasonId, nickname: player.nickname }))
      }
    }
    const rows = data.records.slice().sort((a, b) => Number(b.gameEndTs || 0) - Number(a.gameEndTs || 0)).slice(0, n)
    const passed = rows.filter((r) => r.completeState).length
    await sendText(key, '👤 ' + (player.nickname || player.uid) + '（UID ' + (player.uid || '?') + '）\n最近 ' + rows.length + ' 场：通过 ' + passed + ' 次 / 失败 ' + (rows.length - passed) + ' 次（通过率 ' + Math.round((passed / rows.length) * 100) + '%）')
    return true
  }

  async function adminStats(key, target, wantText) {
    if (!target) {
      await sendText(key, '用法：卫戍查统计 <昵称|UID>\n已绑定：\n' + userListText())
      return true
    }
    const bind = resolveBoundUser(target)
    if (!bind) {
      await sendText(key, '没找到用户：' + target + '\n已绑定：\n' + userListText())
      return true
    }
    await sendText(key, '正在统计 ' + (bind.nickname || bind.uid) + ' 的数据…')
    const data = await loadByQq(key, bind.qq, false)
    if (!data) {
      await sendText(key, (bind.nickname || bind.uid) + ' 的数据没拉到（可能是凭证失效，需要他重新绑定）。')
      return true
    }
    if (!data.records.length) {
      await sendText(key, (bind.nickname || bind.uid) + ' 本赛季还没有战绩。')
      return true
    }
    const player = playerOf(data, bind)
    await sendStats(key, data, bind, wantText)
    const total = data.records.length
    const passed = data.records.filter((r) => r.completeState).length
    await sendText(key, '📊 ' + (player.nickname || player.uid) + '：总场次 ' + total + '，通过 ' + passed + ' 次，通过率 ' + ((passed / total) * 100).toFixed(1) + '%')
    return true
  }

  // ── 自动播报 ────────────────────────────────────────────────────

  async function collectNew(bind) {
    const data = await fetchAll(store, bind.qq)
    const recs = data.records || []
    if (!recs.length) return null
    const maxTs = Math.max.apply(null, recs.map(gameTs))
    const lastTs = Number(bind.lastTs || 0)

    // 第一次跑 / 换赛季：只记基线，不补发历史
    if (String(bind.lastSeason || '') !== String(data.seasonId || '') || !lastTs) {
      store.patch(bind.qq, { lastSeason: data.seasonId, lastTs: maxTs })
      log('[weizhu] 基线更新 qq=' + bind.qq + ' season=' + data.seasonId + ' ts=' + maxTs)
      return null
    }

    const fresh = recs.filter((r) => gameTs(r) > lastTs).sort((a, b) => gameTs(a) - gameTs(b))
    if (!fresh.length) return null
    store.patch(bind.qq, { lastTs: maxTs })
    log('[weizhu] 发现新对局 qq=' + bind.qq + ' 条数=' + fresh.length)
    return { qq: bind.qq, bind, records: fresh.slice(0, MAX_PUSH_PER_ROUND), resource: data.resource, seasonId: data.seasonId }
  }

  async function notifyInvalid(bind) {
    if (bind.invalidNotified) return
    store.patch(bind.qq, { invalidNotified: true, pushEnabled: false })
    if (!bind.scene) return
    try {
      await sendText(bind.scene, '⚠️ 卫戍协议绑定已失效（森空岛凭证过期），请重新发「卫戍绑定」')
    } catch (e) {
      log('[weizhu] 失效提醒发送失败：' + (e && e.message ? e.message : e))
    }
  }

  async function pushGroup(sceneKey, items, seasonId, resource) {
    const first = items[0]
    const targets = []
    for (const it of items) {
      const sc = it.bind.scene
      if (sc && targets.indexOf(sc) < 0) targets.push(sc)
    }
    if (!targets.length) return

    let png = null
    let label = ''
    if (items.length === 1) {
      const r = first.record
      label = 'weizhu-push-' + gameTs(r)
      try {
        const svg = matchCard(r, { seasonId, bossName, resource, player: { nickname: first.bind.nickname } })
        png = null
        const mod = await loadRenderer()
        const size = svgSize(svg, 760, 900)
        const out = await mod.renderSvgPng(svg, { label, width: size.width, height: size.height })
        png = out && out.png ? out.png : out
      } catch (e) {
        log('[weizhu] 播报渲染失败，改发文字：' + (e && e.message ? e.message : e))
      }
      for (const key of targets) {
        await sendText(key, '🆕 卫戍协议 · 新对局完成')
        if (Buffer.isBuffer(png) && png.length) await sendMedia(key, png, { kind: 'image', mime: 'image/png', caption: '' })
        await sendText(key, oneLine(r))
      }
    } else {
      const players = items.map((it) => ({ nickname: it.bind.nickname || it.bind.uid || '博士', record: it.record }))
      label = 'weizhu-push-multi-' + gameTs(first.record)
      try {
        const svg = multiMatchCard(players, { seasonId, resource })
        const mod = await loadRenderer()
        const size = svgSize(svg, 760, 900)
        const out = await mod.renderSvgPng(svg, { label, width: size.width, height: size.height })
        png = out && out.png ? out.png : out
      } catch (e) {
        log('[weizhu] 组队战报渲染失败，改发文字：' + (e && e.message ? e.message : e))
      }
      for (const key of targets) {
        await sendText(key, '🆕 卫戍协议 · 组队战报（' + items.length + ' 人同局）')
        if (Buffer.isBuffer(png) && png.length) await sendMedia(key, png, { kind: 'image', mime: 'image/png', caption: '' })
        for (const it of items) await sendText(key, (it.bind.nickname || it.bind.uid || '博士') + '：' + oneLine(it.record))
      }
    }

    const now = Date.now()
    for (const it of items) store.patch(it.qq, { lastPushAt: now })
    void sceneKey
  }

  async function pollOnce() {
    if (!enabled(cfgNow())) return
    if (polling) return
    polling = true
    try {
      const binds = store.list()
      const collected = []
      for (const bind of binds) {
        if (!bind.cred) continue
        if (bind.pushEnabled === false) continue
        if (!bind.scene) continue
        try {
          const item = await collectNew(bind)
          if (item) collected.push(item)
        } catch (e) {
          if (e instanceof SklandAuthError || (e && e.auth)) {
            log('[weizhu] 凭证失效 qq=' + bind.qq)
            await notifyInvalid(bind)
          } else {
            log('[weizhu] 轮询失败 qq=' + bind.qq + '：' + (e && e.message ? e.message : e))
          }
        }
        await sleep(FETCH_GAP_MS)
      }
      if (!collected.length) return

      // 按 sceneId 分组：同一局多名绑定玩家合并成组队战报
      const groups = new Map()
      for (const it of collected) {
        for (const r of it.records) {
          const sk = String(r.sceneId || '') || (it.qq + '-' + gameTs(r))
          if (!groups.has(sk)) groups.set(sk, [])
          groups.get(sk).push({ qq: it.qq, bind: it.bind, record: r, seasonId: it.seasonId, resource: it.resource })
        }
      }

      let pushed = 0
      for (const [sceneKey, items] of groups) {
        if (pushed >= MAX_PUSH_PER_ROUND) break
        if (store.seenScene(sceneKey)) {
          log('[weizhu] 对局 ' + sceneKey + ' 已播报过，跳过')
          continue
        }
        try {
          await pushGroup(sceneKey, items, items[0].seasonId, items[0].resource)
          store.markScene(sceneKey, Date.now())
          pushed += 1
          log('[weizhu] 播报完成 scene=' + sceneKey + ' 人数=' + items.length)
        } catch (e) {
          log('[weizhu] 播报失败 scene=' + sceneKey + '：' + (e && e.message ? e.message : e))
        }
        await sleep(1500)
      }
    } finally {
      polling = false
    }
  }

  function startPolling() {
    if (pollTimer) return
    // 首轮延后一分钟，别跟启动抢资源
    const boot = setTimeout(() => {
      pollOnce().catch((e) => log('[weizhu] 首轮轮询异常：' + (e && e.message ? e.message : e)))
    }, 60 * 1000)
    if (boot.unref) boot.unref()
    pollTimer = setInterval(() => {
      pollOnce().catch((e) => log('[weizhu] 轮询异常：' + (e && e.message ? e.message : e)))
    }, POLL_MS)
    if (pollTimer.unref) pollTimer.unref()
    log('[weizhu] 自动播报已启动，间隔 ' + Math.round(POLL_MS / 1000) + 's')
  }

  // ── 入口 ────────────────────────────────────────────────────────

  async function handle({ key, text, qq, nickname, cfg }) {
    cachedCfg = cfg
    if (!enabled(cfg)) return false
    startPolling()
    const t = cleanText(text)
    if (!t || t.length > 60) return false

    // 老绑定（部署前绑的）没有 scene，谁说话就顺手把当前会话补上
    const bindNow = store.get(qq)
    if (bindNow && !bindNow.scene) store.patch(qq, { scene: key })

    const cmd = parseCommand(t)
    if (cmd) {
      const { sub, tail } = cmd
      const args = readTail(tail)
      const admins = adminSet(cfg)
      const isAdmin = admins.has(String(qq))

      if (sub === 'help') { await sendText(key, helpText()); return true }
      if (sub === 'hint') { await sendText(key, '卫戍协议助手 · 发「卫戍帮助」看用法，发「卫戍绑定」绑森空岛'); return true }

      if (sub === 'bind') return startBind(key, qq, nickname)

      if (sub === 'unbind') {
        const ok = store.remove(qq)
        if (pending.has(qq)) { clearTimeout(pending.get(qq).timer); pending.delete(qq) }
        lastQuery.delete(qq)
        await sendText(key, ok ? '解绑了。' : '本来就没绑。')
        return true
      }

      if (sub === 'status') {
        const b = store.get(qq)
        if (!b) { await sendText(key, '还没绑森空岛。发「卫戍绑定」。'); return true }
        const lines = [
          '卫戍协议绑定信息',
          '账号：' + (b.nickname || '未知') + (b.channel ? '（' + b.channel + '）' : ''),
          'UID：' + (b.uid || '?'),
          '新对局播报：' + (b.pushEnabled === false ? '关闭' : '开启') + (b.scene ? '' : '（未记录会话）'),
          '上次播报：' + (b.lastPushAt ? fmtTime(b.lastPushAt / 1000) : '暂无'),
          '绑定时间：' + (b.boundAt ? fmtTime(b.boundAt / 1000) : '?'),
        ]
        await sendText(key, lines.join('\n'))
        return true
      }

      if (sub === 'push') {
        const b = store.get(qq)
        if (!b) { await sendText(key, '还没绑森空岛。发「卫戍绑定」。'); return true }
        const a = String(args.target || '').toLowerCase()
        const on = ['开', '开启', 'on', '1', 'true']
        const off = ['关', '关闭', 'off', '0', 'false']
        if (on.indexOf(a) >= 0) {
          store.patch(qq, { pushEnabled: true, invalidNotified: false, scene: key })
          await sendText(key, '已开启新对局自动播报（发到这个会话）')
          return true
        }
        if (off.indexOf(a) >= 0) {
          store.patch(qq, { pushEnabled: false })
          await sendText(key, '已关闭新对局自动播报')
          return true
        }
        await sendText(key, '当前播报：' + (b.pushEnabled === false ? '关闭' : '开启') + '\n用法：卫戍推送 开 / 卫戍推送 关')
        return true
      }

      if (sub === 'adminUsers') {
        if (!isAdmin) { await sendText(key, '仅管理员可用'); return true }
        await sendText(key, '已绑定的卫戍用户：\n' + userListText())
        return true
      }

      if (sub === 'adminLookup') {
        if (!isAdmin) { await sendText(key, '仅管理员可用'); return true }
        return adminLookup(key, args.target, args.num, args.wantText)
      }

      if (sub === 'adminStats') {
        if (!isAdmin) { await sendText(key, '仅管理员可用'); return true }
        return adminStats(key, args.target, args.wantText)
      }

      return doSelfQuery(key, qq, sub, args.num, args.wantText)
    }

    // 自然语言只对已绑定的人生效，未绑定直接放行给 AI 闲聊
    const ask = /^\s*(?:我|俺)?\s*(?:的)?\s*卫戍(?:协议)?\s*(?:战绩|数据|统计|打得|玩得|成绩|怎么样|如何)\s*[？?]?\s*$|^\s*(?:看看|查查|查一下)\s*(?:我)?\s*(?:的)?\s*卫戍(?:协议)?\s*(?:战绩|统计|数据)?\s*[？?]?\s*$/i
    if (ask.test(t)) {
      const b = store.get(qq)
      if (!b || !b.cred) return false
      return /统计|数据|几场|多少场|胜率|通过率/.test(t) ? doSelfQuery(key, qq, 'stats', 0, false) : doSelfQuery(key, qq, 'history', 10, false)
    }
    return false
  }

  // getConfig 由 bridge 注入（() => cfg）；没注入就自己读 config.json 判断开关
  if (enabled(cfgNow())) startPolling()
  return { enabled, handle, store, pollOnce, startPolling, _pending: pending }
}
