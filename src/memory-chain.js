// 记忆链（L0 原文库 + L3 检索 recall + 会话摘要 + selfNote）
// 设计原则：**只做加法**——桥接主链路任何异常都不能影响 QQ 收发。
// 存储全部落在 state/memory/ 下，纯本地，无外部依赖。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { atomicWriteJson } from './bridge-config.js'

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
    if (!db.prepare('PRAGMA table_info(msg)').all().some((c) => c.name === 'sender_id')) db.exec('ALTER TABLE msg ADD COLUMN sender_id TEXT')
    db.exec('CREATE INDEX IF NOT EXISTS idx_msg_key_sender_t ON msg(key, sender_id, t)')
    // 2026-11-19：被想起过的记忆衰减更慢（间隔重复）。字段是后来加的，老库走 ALTER 补。
    try { db.exec('ALTER TABLE msg ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 0') } catch { }
    try { db.exec('ALTER TABLE msg ADD COLUMN last_hit INTEGER NOT NULL DEFAULT 0') } catch { }
    // 2026-12-05：从 AgentSoul 的 aurabot 记忆层移植。importance 决定这条记忆该记住多牢
    // （0.5 是默认，聊天里提炼出的约定/事实可以标更高），hit_days 是「被想起来的独立天数」。
    try { db.exec('ALTER TABLE msg ADD COLUMN importance REAL NOT NULL DEFAULT 0.5') } catch { }
    try { db.exec('ALTER TABLE msg ADD COLUMN hit_days INTEGER NOT NULL DEFAULT 0') } catch { }
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS msg_fts USING fts5(text, tokenize='trigram', content='msg', content_rowid='rowid')`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS msg_ai AFTER INSERT ON msg BEGIN
      INSERT INTO msg_fts(rowid, text) VALUES (new.rowid, new.text); END`)
    db.exec(`CREATE TRIGGER IF NOT EXISTS msg_ad AFTER DELETE ON msg BEGIN
      INSERT INTO msg_fts(msg_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END`)
  } catch (error) {
    dbBroken = true
    log('记忆链：SQLite 不可用，退回 JSONL/LIKE 检索：' + (error?.message ?? error))
  }

  // 2026-12-05（移植自 aurabot）：一条记忆有多值得记牢，由内容自己说话。
  // 约定、身份、偏好、明确的「记住」比闲聊高；纯表情/图片占位符最低。
  const IMPORTANCE_HIGH_RE = /记住|记一下|答应|约定|说好|以后都|每次都|我喜欢|我讨厌|我不喜欢|我叫|我是|我住|生日|过敏|忌口/
  const IMPORTANCE_LOW_RE = /^\[?(?:\u56fe\u7247|\u8868\u60c5|\u8bed\u97f3|\u89c6\u9891|\u6587\u4ef6)\]?$|^\s*$/
  function importanceOf(text, isSelf) {
    const s = String(text || '')
    if (IMPORTANCE_LOW_RE.test(s)) return 0.25
    if (IMPORTANCE_HIGH_RE.test(s)) return 0.8
    if (isSelf) return 0.4
    return 0.5
  }
  const insMsg = db && !dbBroken ? db.prepare('INSERT OR IGNORE INTO msg (id, key, t, sender, is_self, text, sender_id, importance) VALUES (?,?,?,?,?,?,?,?)') : null

  // 会话最近一次请求的输入 token（由桥接的 usage 事件喂）
  const sessionInput = new Map() // sessionId -> tokens
  const injected = new Map() // `${sessionId}` -> true（摘要/selfNote 是否已在该会话注入过）

  function monthFile(t) {
    const d = new Date(Number(t) || Date.now())
    return path.join(dir, `raw-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`)
  }

  /** L0：文本 + 媒体标记，append-only。返回是否真的写了新记录。 */
  function archive({ key, id, t, sender, isSelf, text, media, senderId, importance }) {
    try {
      const body = String(text ?? '').trim()
      if (!body) return false
      const time = Number(t) || Date.now()
      const msgId = String(id || crypto.createHash('sha1').update(`${key}:${time}:${body}`).digest('hex').slice(0, 16))
      const imp = Number.isFinite(Number(importance)) ? Math.max(0, Math.min(1, Number(importance))) : importanceOf(body, isSelf)
      const rec = { key: String(key), id: msgId, t: time, sender: String(sender || ''), is_self: isSelf ? 1 : 0, text: body.slice(0, 500), importance: imp }
      if (!isSelf && String(key).startsWith('group:') && /^[1-9]\d{0,19}$/.test(String(senderId ?? ''))) rec.sender_id = String(senderId)
      fs.appendFileSync(monthFile(time), JSON.stringify(rec) + '\n', 'utf8')
      if (insMsg) {
        try { insMsg.run(rec.id, rec.key, rec.t, rec.sender, rec.is_self, rec.text, rec.sender_id ?? null, rec.importance) } catch {}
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

  // 时间衰减：基础 7 天半衰，地板 0.12。
  // 被召回过的记忆半衰期拉长（间隔重复，SM-2 的做法）：被想起 1 次变 14 天，3 次变 28 天，封顶 7 倍。
  // 不删数据，只让旧的、没人再提的排不到前面（2026-11-19）。
  const DECAY_HALF_DAYS = 7
  const DECAY_FLOOR = 0.12
  const HIT_BOOST_CAP = 6
  // 取回候选比需要的多，重排后再截断。候选少的时候归一化没意义，直接原样返回。
  const CAND = 30

  // 2026-12-05：重排算法换成 AgentSoul aurabot 记忆层那套（BM25 归一化 × 重要程度 × 遗忘曲线）。
  // 与旧版的差别：
  //   1. 遗忘曲线用「被想起的独立天数」拉长 τ，而不只是「被想起次数」翻半衰期 ——
  //      同一天想起 20 次不该比连续 20 天想起一次记得更牢。
  //   2. importance 参与打分（0.6~1.4 倍）：约定、身份、偏好这类该记牢的不被闲聊淹没。
  //   3. 时间因子用 0.55 + 0.45*retention，不再让「很久没提」直接归零（旧版地板 0.12 太狠）。
  const RETENTION_TAU_BASE = 20;   // 天的基数
  function retentionOf(row, now) {
    const last = Math.max(Number(row.t || 0), Number(row.last_hit || 0));
    const days = Math.max(0, (now - last) / 86400000);
    const strength = 1 + Math.min(10, Number(row.hit_days || 0));
    // hit_count 仍起作用：被反复想起的稍慢遗忘，但权重压到 1/3，避免和 hit_days 重复计算。
    const repeat = 1 + Math.min(HIT_BOOST_CAP, Math.max(0, Number(row.hit_count || 0))) / 3;
    const tau = RETENTION_TAU_BASE * strength * repeat * (0.5 + (Number(row.importance) || 0.5));
    return Math.exp(-days / tau);
  }
  function rerank(rows, n) {
    if (rows.length <= 1) return rows.slice(0, n);
    const now = Date.now();
    // LIKE 分支查不出 BM25 rank：给个随时间单调的替代值，否则 NaN 会让整段归一化失效。
    const raw = rows.map((r) => (r.rank == null ? -1e6 + Number(r.t || 0) / 1e10 : -Number(r.rank)));
    const mn = Math.min(...raw);
    const mx = Math.max(...raw);
    const span = mx - mn;
    const scored = rows.map((r, i) => {
      // BM25 归一化到 0.15~1
      const nr = span > 0 ? 0.15 + 0.85 * ((raw[i] - mn) / span) : 1;
      const importance = 0.6 + 0.8 * (Number(r.importance) || 0.5);
      const fresh = 0.55 + 0.45 * retentionOf(r, now);
      return { r, v: nr * importance * fresh };
    });
    scored.sort((a, b) => b.v - a.v);
    return scored.slice(0, n).map((x) => x.r);
  }

  /** L3：检索原文库。2 字查询走 LIKE（trigram 最短 3 字）。 */
  function recall({ key, query, limit = 6, senderId, groupAdmin = false }) {
    const q = String(query ?? '').trim()
    const n = Math.max(1, Math.min(20, Number(limit) || 6))
    if (!q) return []
    const memberOnly = String(key || '').startsWith('group:') && groupAdmin !== true
    const member = String(senderId ?? '')
    if (memberOnly && !/^[1-9]\d{0,19}$/.test(member)) return []
    const memberArgs = memberOnly ? [member] : []
    const rows = []
    const want = Math.max(n, CAND)
    try {
      if (db && !dbBroken && q.length >= 3) {
        const stmt = key
          ? db.prepare('SELECT m.id, m.key, m.t, m.sender, m.is_self, m.text, m.hit_count, m.last_hit, m.hit_days, m.importance, rank FROM msg_fts f JOIN msg m ON m.rowid = f.rowid WHERE msg_fts MATCH ? AND m.key = ?' + (memberOnly ? ' AND m.sender_id = ?' : '') + ' ORDER BY rank LIMIT ?')
          : db.prepare('SELECT m.id, m.key, m.t, m.sender, m.is_self, m.text, m.hit_count, m.last_hit, m.hit_days, m.importance, rank FROM msg_fts f JOIN msg m ON m.rowid = f.rowid WHERE msg_fts MATCH ? ORDER BY rank LIMIT ?')
        const got = key ? stmt.all(ftsQuery(q), String(key), ...memberArgs, want) : stmt.all(ftsQuery(q), want)
        rows.push(...got)
      }
    } catch (error) {
      log('记忆链：FTS 查询失败，回退 LIKE：' + (error?.message ?? error))
    }
    if (!rows.length && db && !dbBroken) {
      try {
        const like = `%${q.replace(/[%_]/g, '')}%`
        const stmt = key
          ? db.prepare('SELECT id, key, t, sender, is_self, text, hit_count, last_hit, hit_days, importance FROM msg WHERE key = ?' + (memberOnly ? ' AND sender_id = ?' : '') + ' AND text LIKE ? ORDER BY t DESC LIMIT ?')
          : db.prepare('SELECT id, key, t, sender, is_self, text, hit_count, last_hit, hit_days, importance FROM msg WHERE text LIKE ? ORDER BY t DESC LIMIT ?')
        const got = key ? stmt.all(String(key), ...memberArgs, like, n) : stmt.all(like, n)
        rows.push(...got)
      } catch (error) {
        log('记忆链：LIKE 查询失败：' + (error?.message ?? error))
      }
    }
    const picked = rerank(rows, n)
    // 被想起来的记忆会记得更牢：累加命中次数，衰减随之变慢（2026-11-19）
    if (db && !dbBroken && picked.length) {
      try {
        // hit_days 只记「不同的日子想起过」：同一天里想起 20 次不该算 20 次复习。
        const bumpStmt = db.prepare(
          'UPDATE msg SET hit_count = hit_count + 1, last_hit = ?, ' +
          'hit_days = hit_days + CASE WHEN last_hit IS NULL OR ? - last_hit >= 86400000 THEN 1 ELSE 0 END ' +
          'WHERE id = ?'
        )
        const nowT = Date.now()
        for (const r of picked) if (r.id) bumpStmt.run(nowT, nowT, String(r.id))
      } catch (error) {
        log('记忆链：更新命中次数失败 ' + (error?.message ?? error))
      }
    }
    return picked
  }

  function count() {
    try { return db && !dbBroken ? db.prepare('SELECT COUNT(*) c FROM msg').get().c : 0 } catch { return 0 }
  }

  // ── 会话摘要 ────────────────────────────────────────────────────────────
  function loadSummaries(forWrite = false) {
    try {
      const obj = JSON.parse(fs.readFileSync(summaryFile, 'utf8').replace(/^\uFEFF/, ''))
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj
    } catch (error) {
      if (error?.code === 'ENOENT') return {}
    }
    if (forWrite) { log('记忆链：摘要文件读取失败，保留原文件'); return null }
    return {}
  }
  function saveSummaries(obj) {
    try { atomicWriteJson(summaryFile, obj); return true }
    catch (error) { log('记忆链：保存摘要失败 ' + (error?.code || 'WRITE_FAILED')); return false }
  }
  function addSummary(key, text, meta = {}) {
    const t = String(text || '').trim()
    if (!t) return null
    const all = loadSummaries(true)
    if (!all) return null
    const list = Array.isArray(all[key]) ? all[key] : []
    const item = { t: Date.now(), text: t.slice(0, 400), input: Number(meta.input) || 0 }
    const source = meta.source
    if (source?.kind === 'recent-messages' && Number.isSafeInteger(source.messageCount) && source.messageCount >= 1 && source.messageCount <= 60
        && Array.isArray(source.inboundSeqs) && source.inboundSeqs.length <= source.messageCount
        && source.inboundSeqs.every((seq, i, allSeqs) => Number.isSafeInteger(seq) && seq > (allSeqs[i - 1] ?? 0))
        && source.seqFrom === (source.inboundSeqs[0] ?? null) && source.seqTo === (source.inboundSeqs.at(-1) ?? null)) {
      item.source = { kind: source.kind, messageCount: source.messageCount, seqFrom: source.seqFrom, seqTo: source.seqTo, inboundSeqs: [...source.inboundSeqs] }
    }
    list.push(item)
    all[key] = list.slice(-8)
    return saveSummaries(all) ? item : null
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
