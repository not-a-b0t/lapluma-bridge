// 绑定表 —— 独立文件，不进 config.json，避免和主配置互相牵连。
//
// 结构：{
//   "binds": { "2372525666": { cred, token, uid, nickname, channel, boundAt,
//                              scene, pushEnabled, lastTs, lastSeason,
//                              invalidNotified, lastPushAt } },
//   "meta": { "pushedScenes": { "<sceneId>": <ts> } }
// }
// QQ 号是字符串 key。cred 是森空岛长期凭证，token 是短期的（会自动刷新后写回）。
//
// scene  = 绑定发生在哪个会话（群号/私聊 key），自动播报就往这里发。
// lastTs = 上次轮询见到的最新一局时间戳，用来判断"新对局"。

import fs from 'node:fs'
import path from 'node:path'

const FILE = 'weizhu.json'
const PUSHED_KEEP = 800 // 去重表最多留这么多条，超出按时间淘汰

export function createStore(root) {
  const dir = path.join(root, 'state')
  const file = path.join(dir, FILE)
  let cache = null

  function load() {
    if (cache) return cache
    try {
      cache = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      cache = { binds: {}, meta: {} }
    }
    if (!cache || typeof cache !== 'object') cache = { binds: {}, meta: {} }
    if (!cache.binds || typeof cache.binds !== 'object') cache.binds = {}
    if (!cache.meta || typeof cache.meta !== 'object') cache.meta = {}
    if (!cache.meta.pushedScenes || typeof cache.meta.pushedScenes !== 'object') cache.meta.pushedScenes = {}
    return cache
  }

  function save() {
    try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 目录已存在 */ }
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  }

  return {
    file,
    get(qq) {
      return load().binds[String(qq)] || null
    },
    set(qq, data) {
      const d = load()
      d.binds[String(qq)] = { ...data, boundAt: data.boundAt || Date.now() }
      save()
      return d.binds[String(qq)]
    },
    patch(qq, data) {
      const d = load()
      const k = String(qq)
      if (!d.binds[k]) return null
      d.binds[k] = { ...d.binds[k], ...data }
      save()
      return d.binds[k]
    },
    remove(qq) {
      const d = load()
      const k = String(qq)
      if (!d.binds[k]) return false
      delete d.binds[k]
      save()
      return true
    },
    list() {
      return Object.entries(load().binds).map(function (e) {
        return { qq: e[0], ...e[1] }
      })
    },
    count() {
      return Object.keys(load().binds).length
    },

    // ── 全局附加状态（播报去重表） ──
    meta() {
      return load().meta
    },
    seenScene(sceneId) {
      if (!sceneId) return false
      return !!load().meta.pushedScenes[String(sceneId)]
    },
    markScene(sceneId, ts) {
      if (!sceneId) return
      const d = load()
      d.meta.pushedScenes[String(sceneId)] = ts || Date.now()
      const keys = Object.keys(d.meta.pushedScenes)
      if (keys.length > PUSHED_KEEP) {
        keys.sort(function (a, b) { return d.meta.pushedScenes[a] - d.meta.pushedScenes[b] })
        for (const k of keys.slice(0, keys.length - PUSHED_KEEP)) delete d.meta.pushedScenes[k]
      }
      save()
    },
  }
}
