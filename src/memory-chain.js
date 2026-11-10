// 记忆链（L0 原文库 + L3 检索 recall + 会话摘要 + selfNote）
// 设计原则：**只做加法**——桥接主链路任何异常都不能影响 QQ 收发。
// 存储全部落在 state/memory/ 下，纯本地，无外部依赖。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const SELF_NOTE_CAP = 40

export function createMemoryChain({ root, log = () => {} }) {
  const dir = path.join(root, 'state', 'memory')
  const dbFile = path.join(dir, 'recall.db')
  const summaryFile = path.join(dir, 'summaries.json')
  const selfNoteFile = path.join(dir, 'self-notes.json')
  fs.mkdirSync(dir, { recursive: true })

  let db = null
  let dbBroken = false
  try {
    db = new DatabaseSync(dbFile)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`CREATE TABLE IF NOT EXISTS msg (
      id TEXT PRIMARY KEY, key TEXT NOT NULL, t INTEGER NOT NULL,
      sender TEXT, is_self INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_msg_key_t ON msg(key, t)`)
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS msg_fts USING fts5(text, tokenize='trigram', content='msg', content_rowid='rowid')`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS msg_ai AFTER INSERT ON msg BEGIN
      INSERT INTO msg_fts(rowid, text) VALUES (new.rowid, new.text); END`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS msg_ad AFTER DELETE ON msg BEGIN
      INSERT INTO msg_fts(msg_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END`)
  } catch (error) {
    dbBroken = true
    log('记忆链：SQLite 不可用，退回 JSONL/LIKE 检索：' + (error?.message ?? error))
  }

  const insMsg = db && !dbBroken ? db.prepare('INSERT OR IGNORE INTO msg (id, key, t, sender, is_self, text) VALUES (?,?,?,?,?,?)') : null

  // 会话最近一次请求的输入 token（由桥接的 usage 事件喂）
  const sessionInput = new Map() // sessionId -> tokens
  const injected = new Map() // `${sessionId}` -> true（摘要/selfNote 是否已在该会话注入过）

  function monthFile(t) {
    const d = new Date(Number(t) || Date.now())
    return path.join(dir, `raw-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`)
  }

  /** L0：文本 + 媒体标记，append-only。返回是否真的写了新记录。 */
  function archive({ key, id, t, sender, isSelf, text, media }) {
    try {
      const body = String(text ?? '').trim()
      if (!body) return false
      const time = Number(t) || Date.now()
      const msgId = String(id || crypto.createHash('sha1').update(`${key}:${time}:${body}`).digest('hex').slice(0, 16))
      const rec = { key: String(key), id: msgId, t: time, sender: String(sender || ''), is_self: isSelf ? 1 : 0, text: body.slice(0, 500) }
      fs.appendFileSync(monthFile(time), JSON.stringify(rec) + '\n', 'utf8')
      if (insMsg) {
        try { insMsg.run(rec.id, rec.key, rec.t, rec.sender, rec.is_self, rec.text) } catch {}
      }
      return true
    } catch (error) {
      log('记忆链：归档失败 ' + (error?.message ?? error))
      return false
    }
  }

  function ftsQuery(q) {
    // FTS5 语法字符要用双引号包起来，内部双引号翻倍
    return '"' + String(q).replace(/["]/g, '""') + '"'
  }

  /** L3：检索原文库。2 字查询走 LIKE（trigram 最短 3 字）。 */
  function recall({ key, query, limit = 6 }) {
    const q = String(query ?? '').trim()
    const n = Math.max(1, Math.min(20, Number(limit) || 6))
    if (!q) return []
    const rows = []
    try {
      if (db && !dbBroken && q.length >= 3) {
        const stmt = key
          ? db.prepare('SELECT m.key, m.t, m.sender, m.is_self, m.text FROM msg_fts f JOIN msg m ON m.rowid = f.rowid WHERE msg_fts MATCH ? AND m.key = ? ORDER BY rank LIMIT ?')
          : db.prepare('SELECT m.key, m.t, m.sender, m.is_self, m.text FROM msg_fts f JOIN msg m ON m.rowid = f.rowid WHERE msg_fts MATCH ? ORDER BY rank LIMIT ?')
        const got = key ? stmt.all(ftsQuery(q), String(key), n) : stmt.all(ftsQuery(q), n)
        rows.push(...got)
      }
    } catch (error) {
      log('记忆链：FTS 查询失败，回退 LIKE：' + (error?.message ?? error))
    }
    if (!rows.length && db && !dbBroken) {
      try {
        const like = `%${q.replace(/[%_]/g, '')}%`
        const stmt = key
          ? db.prepare('SELECT key, t, sender, is_self, text FROM msg WHERE key = ? AND text LIKE ? ORDER BY t DESC LIMIT ?')
          : db.prepare('SELECT key, t, sender, is_self, text FROM msg WHERE text LIKE ? ORDER BY t DESC LIMIT ?')
        const got = key ? stmt.all(String(key), like, n) : stmt.all(like, n)
        rows.push(...got)
      } catch (error) {
        log('记忆链：LIKE 查询失败：' + (error?.message ?? error))
      }
    }
    return rows
  }

  function count() {
    try { return db && !dbBroken ? db.prepare('SELECT COUNT(*) c FROM msg').get().c : 0 } catch { return 0 }
  }

  // ── 会话摘要 ────────────────────────────────────────────────────────────
  function loadSummaries() {
    try { return JSON.parse(fs.readFileSync(summaryFile, 'utf8')) } catch { return {} }
  }
  function saveSummaries(obj) {
    try { fs.writeFileSync(summaryFile, JSON.stringify(obj, null, 2), 'utf8') } catch (error) { log('记忆链：保存摘要失败 ' + error?.message) }
  }
  function addSummary(key, text, meta = {}) {
    const t = String(text || '').trim()
    if (!t) return null
    const all = loadSummaries()
    const list = Array.isArray(all[key]) ? all[key] : []
    const item = { t: Date.now(), text: t.slice(0, 400), input: Number(meta.input) || 0 }
    list.push(item)
    all[key] = list.slice(-8)
    saveSummaries(all)
    return item
  }
  function latestSummary(key) {
    const list = loadSummaries()[key]
    return Array.isArray(list) && list.length ? list[list.length - 1] : null
  }

  // ── selfNote ───────────────────────────────────────────────────────────
  function loadSelfNotes() {
    try { return JSON.parse(fs.readFileSync(selfNoteFile, 'utf8')) } catch { return {} }
  }
  function appendSelfNote(key, text) {
    const t = String(text || '').trim().slice(0, 300)
    if (!t) return null
    const all = loadSelfNotes()
    const list = Array.isArray(all[key]) ? all[key] : []
    const dup = list.find((x) => x.text === t)
    if (dup) { dup.t = Date.now(); saveSelfNotes(all); return dup }
    const item = { t: Date.now(), text: t }
    list.push(item)
    all[key] = list.slice(-SELF_NOTE_CAP)
    saveSelfNotes(all)
    return item
  }
  function saveSelfNotes(all) {
    try { fs.writeFileSync(selfNoteFile, JSON.stringify(all, null, 2), 'utf8') } catch (error) { log('记忆链：保存 selfNote 失败 ' + error?.message) }
  }
  function selfNotes(key) {
    const list = loadSelfNotes()[key]
    return Array.isArray(list) ? list : []
  }

  // ── 每会话首唤醒注入（摘要 + selfNote），同一个 sessionId 只注入一次 ──
  function pendingInjection(key, sessionId) {
    if (!sessionId) return ''
    const mark = String(sessionId)
    if (injected.has(mark)) return ''
    const parts = []
    const sum = latestSummary(key)
    if (sum && Date.now() - sum.t < 7 * 24 * 3600 * 1000) {
      parts.push(`【上次对话摘要】${sum.text}`)
    }
    const notes = selfNotes(key).slice(-8).map((x) => '- ' + x.text)
    if (notes.length) parts.push('【你写给自己的笔记】\n' + notes.join('\n'))
    if (!parts.length) return ''
    injected.set(mark, true)
    if (injected.size > 500) {
      const first = injected.keys().next().value
      injected.delete(first)
    }
    return parts.join('\n\n') + '\n\n'
  }

  function archiveTopic(key, topic) {
    try {
      const rec = { k: 'topic', key: String(key), t: Date.now(), topic }
      fs.appendFileSync(path.join(dir, 'archived-topics.jsonl'), JSON.stringify(rec) + '\n', 'utf8')
      return true
    } catch (error) {
      log('记忆链：归档话题失败 ' + (error?.message ?? error))
      return false
    }
  }

  function noteInput(sessionId, tokens) {
    if (!sessionId) return
    const v = Number(tokens) || 0
    if (v > 0) sessionInput.set(sessionId, v)
  }
  function inputOf(sessionId) {
    return sessionInput.get(sessionId) || 0
  }
  function forgetSession(sessionId) {
    sessionInput.delete(sessionId)
  }

  return {
    dir,
    archive,
    archiveTopic,
    recall,
    count,
    addSummary,
    latestSummary,
    appendSelfNote,
    selfNotes,
    pendingInjection,
    noteInput,
    inputOf,
    forgetSession,
    get messageCount() { return count() }
  }
}
