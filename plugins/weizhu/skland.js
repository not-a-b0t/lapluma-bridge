// 森空岛客户端 —— 从 astrbot_plugin_weizhu/skland.py 移植到 Node
//
// 三件事：扫码拿 cred、用 cred 换 token、带签名查战绩。
// 签名 = HMAC-SHA256(token, path+query+ts+profile) → hex → MD5。
// 关键：profile 的四个字段（platform/timestamp/dId/vName）是**独立的 HTTP header**，
//       不是塞进一个叫 profile 的 header 里。
//
// 所有请求都不带 cookie，纯 header 认证。凭证只存本地，不外发。
// 2026-11-20：fetchAll 额外返回 resource（bonds/strategies/versionInfo），
//              供渲染层把 bandId / bondId 映射成中文名；补 playerInfo 拿游戏内昵称。

import { createHash, createHmac } from 'node:crypto'

const APP_CODE = '4ca99fa6b56cc2ba'
const UA = 'Skland/1.32.1 (com.hypergryph.skland; build:103201004; Android 33; ) Okhttp/4.11.0'
const AS = 'https://as.hypergryph.com'
const ZONAI = 'https://zonai.skland.com'
const VNAME = '1.21.0'
const AUTH_CODES = new Set([10002, 10003, 10004, 10005])

export class SklandAuthError extends Error {
  constructor(msg) {
    super(msg)
    this.name = 'SklandAuthError'
    this.auth = true
  }
}

async function req(url, options) {
  const o = options || {}
  const method = o.method || 'GET'
  const body = o.body || null
  const headers = o.headers || {}
  const timeout = o.timeout || 20000
  const r = await fetch(url, {
    method,
    headers: {
      'User-Agent': UA,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 非 JSON 就走 failure 分支 */ }
  return { status: r.status, ok: r.ok, json, text }
}

function failure(r, prefix) {
  const code = r && r.json ? r.json.code : undefined
  const msg = (r && r.json ? (r.json.message || r.json.msg) : '') || ('HTTP ' + (r ? r.status : '?'))
  if (r && (r.status === 401 || AUTH_CODES.has(code))) return new SklandAuthError(prefix + '：' + msg)
  const e = new Error(prefix + '：' + msg + (code != null ? '（code=' + code + '）' : ''))
  e.code = code
  return e
}

// ── 扫码 ────────────────────────────────────────────────────────────

// 第一步：建一个扫码会话，返回 scanId。二维码内容 = hypergryph://scan_login?scanId=xxx
export async function qrStart() {
  const r = await req(AS + '/general/v1/gen_scan/login', { method: 'POST', body: { appCode: APP_CODE } })
  if (!r.json || r.json.status !== 0) throw new Error('生成二维码失败：' + ((r.json && r.json.msg) || r.status))
  const scanId = r.json.data && r.json.data.scanId
  if (!scanId) throw new Error('生成二维码失败：没有 scanId')
  return { scanId, qrContent: 'hypergryph://scan_login?scanId=' + scanId }
}

// 第二步：轮询扫码状态。status=0 且带 scanCode = 已在手机上确认。
export async function qrPoll(scanId) {
  const r = await req(AS + '/general/v1/scan_status?scanId=' + encodeURIComponent(scanId))
  const j = r.json || {}
  const code = (j.data && j.data.scanCode) || ''
  if (j.status === 0 && code) return { state: 'scanned', scanCode: code }
  if (/过期|失效|expire/i.test(String(j.msg || ''))) return { state: 'expired', scanCode: '' }
  return { state: 'wait', scanCode: '' }
}

// 第三步：scanCode → 鹰角 token → OAuth code → 森空岛 cred
export async function qrFinish(scanCode) {
  const t = await req(AS + '/user/auth/v1/token_by_scan_code', { method: 'POST', body: { scanCode } })
  const hgToken = t.json && t.json.data && t.json.data.token
  if (!hgToken) throw new Error('扫码登录失败：' + ((t.json && t.json.msg) || '没有 token'))

  const g = await req(AS + '/user/oauth2/v2/grant', { method: 'POST', body: { appCode: APP_CODE, type: 0, token: hgToken } })
  const code = g.json && g.json.data && g.json.data.code
  if (!code) throw new Error('森空岛授权失败：' + ((g.json && g.json.msg) || '没有 code'))

  const c = await req(ZONAI + '/api/v1/user/auth/generate_cred_by_code', { method: 'POST', body: { kind: 1, code } })
  const d = c.json && c.json.data
  if (!d || !d.cred) throw new Error('换取森空岛凭证失败：' + ((c.json && c.json.message) || '没有 cred'))
  return { cred: d.cred, token: d.token || '', userId: d.userId }
}

// ── 签名 ────────────────────────────────────────────────────────────

function signHeaders(input) {
  const path = input.path
  const query = input.query || ''
  const token = input.token || ''
  const cred = input.cred
  const uid = input.uid || ''
  const ts = String(Math.floor(Date.now() / 1000))
  const profileStr = JSON.stringify({ platform: '1', timestamp: ts, dId: '', vName: VNAME })
  const payload = path + query + ts + profileStr
  const key = token || '\x00'
  const signed = createHmac('sha256', key).update(payload).digest('hex')
  const sign = createHash('md5').update(signed).digest('hex')
  const headers = {
    platform: '1',
    timestamp: ts,
    dId: '',
    vName: VNAME,
    sign,
    language: 'zh-hans-CN',
    cred,
  }
  if (token) headers.token = token
  if (uid) headers['sk-game-role'] = '1_' + uid + '_0'
  return headers
}

// query 的顺序必须与 URL 完全一致，所以手工拼，不用 URLSearchParams 重排
function qs(params) {
  return Object.entries(params)
    .filter(function (e) { return e[1] !== undefined && e[1] !== null && e[1] !== '' })
    .map(function (e) { return e[0] + '=' + encodeURIComponent(String(e[1])) })
    .join('&')
}

async function zonaiGet(path, params, auth, options) {
  const p = params || {}
  const o = options || {}
  const query = qs(p)
  const headers = signHeaders({ path, query, token: auth.token, cred: auth.cred, uid: o.useUid ? (o.uid || '') : '' })
  const url = ZONAI + path + (query ? '?' + query : '')
  const r = await req(url, { headers })
  const code = r.json ? r.json.code : undefined
  if (!r.json || r.status === 401 || AUTH_CODES.has(code) || (code != null && code !== 0)) {
    throw failure(r, path)
  }
  return r.json.data || {}
}

// ── 业务 ────────────────────────────────────────────────────────────

// cred 换新 token。header 里不带 token，只带 cred。
export async function refreshToken(input) {
  const cred = input.cred
  const headers = signHeaders({ path: '/api/v1/auth/refresh', query: '', token: '', cred })
  const r = await req(ZONAI + '/api/v1/auth/refresh', { headers })
  const t = r.json && r.json.data && r.json.data.token
  if (!t) throw failure(r, '刷新森空岛 token')
  return t
}

// 角色列表。挑 appCode === 'arknights' 的第一个。
export async function listBinding(auth) {
  const data = await zonaiGet('/api/v1/game/player/binding', {}, auth)
  const out = []
  for (const app of data.list || []) {
    if (app.appCode !== 'arknights') continue
    for (const b of app.bindingList || []) {
      out.push({
        uid: String(b.uid || ''),
        nickname: b.nickName || b.nickname || '',
        channel: b.channelName || '',
        level: b.level,
      })
    }
  }
  return out
}

// 玩家信息（含游戏内昵称与头像 URL）
export async function playerInfo(auth, uid) {
  const data = await zonaiGet('/api/v1/game/player/info', { uid }, auth, { uid, useUid: true })
  const st = data.status || {}
  return {
    uid: String(st.uid || uid || ''),
    nickname: st.name || '',
    level: st.level,
    avatarUrl: (st.avatar && st.avatar.url) || '',
  }
}

// 卫戍协议赛季资源表：{ versionInfo, bonds, strategies, chars, items, image, ... }
export async function garrisonResource(auth, uid) {
  const data = await zonaiGet('/api/v1/game/garrison/guide/resource', {}, auth, { uid, useUid: true })
  return data || {}
}

// 对局记录。
export async function historyLog(auth, uid, seasonId) {
  const data = await zonaiGet('/api/v1/game/garrison/guide/history-log', { seasonId }, auth, { uid, useUid: true })
  return Array.isArray(data.records) ? data.records : []
}

// ── 高层封装 ────────────────────────────────────────────────────────

// 一次拿齐：refresh 换 token（写回 store）→ 绑定角色 → 赛季资源 → 记录。
// 战绩永远走官方接口，不做本地缓存（缓存过的战绩会让她说错"最新"）。
// 但资源表（分队/盟约名）按 seasonId 缓存一小时：它只在换赛季时变。
const RESOURCE_TTL = 3600 * 1000
let resourceCache = null // { seasonId, at, data }

export async function fetchAll(store, qq) {
  const bind = store.get(qq)
  if (!bind || !bind.cred) throw new SklandAuthError('这个 QQ 还没绑定森空岛')
  let token
  try {
    token = await refreshToken({ cred: bind.cred, token: bind.token || '' })
  } catch (e) {
    if (e instanceof SklandAuthError) throw e
    throw new SklandAuthError('森空岛凭证已失效（' + e.message + '）')
  }
  const patch = {}
  if (token !== bind.token) patch.token = token
  const auth = { cred: bind.cred, token }

  // 角色：绑定时存过就直接用，没存过才问一次并写回
  let role = null
  if (bind.uid) {
    role = { uid: bind.uid, nickname: bind.nickname || bind.nickName || '', channel: bind.channel || bind.channelName || '' }
  } else {
    const roles = await listBinding(auth)
    if (!roles.length) throw new Error('这个森空岛账号下没有明日方舟角色')
    role = roles[0]
    patch.uid = role.uid
    patch.nickname = role.nickname || ''
    patch.channel = role.channel || ''
  }

  // 资源表：一小时内复用
  let resource = null
  let seasonId = ''
  if (resourceCache && Date.now() - resourceCache.at < RESOURCE_TTL) {
    resource = resourceCache.data
    seasonId = resourceCache.seasonId
  } else {
    resource = await garrisonResource(auth, role.uid)
    seasonId = (resource.versionInfo && resource.versionInfo.seasonId) || ''
    resourceCache = { seasonId, at: Date.now(), data: resource }
  }

  if (Object.keys(patch).length) store.patch(qq, patch)
  const records = await historyLog(auth, role.uid, seasonId)
  return { role, seasonId, records, resource, auth }
}

// 仅供轮询/管理查询使用：给指定绑定拉一份精简数据（不写回额外字段）
export async function fetchFor(qq, store) {
  return fetchAll(store, qq)
}
