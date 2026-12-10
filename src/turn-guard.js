import fs from 'node:fs';
import path from 'node:path';

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
// 2026-12-09：song 原来是并进 voice 桶的（qq-capability-dispatch 把两者都归为 voice）。
// 后果是点歌和发语音抢同一份额度：同一个 QQ 号在群里点歌、在私聊发语音，
// 共用 mine（按 user 计）那一栏，且都要过下面 60 秒/人 的冷却，
// 于是「发过一条语音之后紧接着点歌」必然 deny=busy。
// 拆成独立桶：点歌按「今天听几首」计，量级远大于语音，冷却只需防连点。
const limits = { draw: [3, 12, 40], voice: [5, 20, 60], song: [10, 30, 100], low: [15, 50, 200] };
// 各 kind 的「同一用户短时重复」冷却窗口（毫秒）。voice 沿用 60 秒，
// song 只要 5 秒：真人连着点两首是正常行为，不该被当刷屏。
const REPEAT_WINDOW_MS = { voice: 60_000, song: 5_000 };
const protectedKey = (key) => /^group:(939242479|561157996)$/.test(key);
const normalize = (s) => [...String(s || '').normalize('NFKC').replace(/\s+/gu, '')];

export function createTurnGuardV2({ root, log, now = Date.now }) {
  const file = path.join(root, 'state', 'quota-v2.json');
  let ledger, quotaError = false;
  try { ledger = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { quotaError = e.code !== 'ENOENT'; }
  if (ledger && (typeof ledger.day !== 'string' || !Array.isArray(ledger.entries) || !ledger.entries.every((e) => e && typeof e.key === 'string' && /^\d+$/.test(e.user) && Object.hasOwn(limits, e.kind) && Number.isSafeInteger(e.seq)))) quotaError = true;
  const active = new Map();
  const wakes = [];
  const backoff = new Map();
  let voiceBusy = false;
  function source(key, msg, reason) {
    if (!msg || !/^\d+$/.test(String(msg.userId || '')) || !Number.isSafeInteger(Number(msg.seq)) || Number(msg.seq) < 1) return null;
    return { key, user: String(msg.userId), seq: Number(msg.seq), reason, msg, time: Number(msg.time) };
  }
  function activeSource(key, sessionId) {
    const current = active.get(key);
    return current && current.sessionId === sessionId && now() - current.at < 15 * 60_000 ? current.event : null;
  }
  function clear(key, sessionId) { if (active.get(key)?.sessionId === sessionId) active.delete(key); }
  function demand(event, complex) {
    if (!event || !/^(?:atMention|nameMention|question|private|replyCheck)(?::.*)?$/.test(String(event.reason || '')) || now() - event.time > 10 * 60_000) return false;
    const text = String(event.msg.plain || event.msg.text || '').trim();
    if (!text || event.msg.contextRestricted || /^(?:别|不用|不要|算了|假如|如果能|好想)/.test(text)) return false;
    return complex(text) || /(?:帮我|请|麻烦你)?(?:查询|翻查|对照|比较|分析|推导|排查|总结|概括|解释)(?:一下)?[^\s。！？?]{5,}/.test(text)
      || (event.msg.hasForward === true && /看看|分析|总结|说了什么|讲了什么/.test(text));
  }
  function admitWake(key, event) {
    if (protectedKey(key)) return true;
    if (!event || (backoff.get(key) || 0) > now()) return false;
    while (wakes.length && now() - wakes[0].t >= 3600_000) wakes.shift();
    if (wakes.length >= 12 || wakes.some((r) => r.user === event.user) || wakes.filter((r) => r.key === key).length >= 2) return false;
    wakes.push({ t: now(), key, user: event.user });
    return true;
  }
  function failed(key) {
    if (protectedKey(key)) return;
    if (backoff.size >= 256) for (const [k, t] of backoff) if (t <= now()) backoff.delete(k);
    if (backoff.size >= 512) backoff.delete(backoff.keys().next().value);
    backoff.set(key, now() + 15 * 60_000);
  }
  function reserve(key, event, kind, operation = kind) {
    if (protectedKey(key)) return () => {};
    // busy 的文案要区分 kind：song 现在有独立桶，若沿用 voice 那句，
    // 用户点歌被防连点挡住时会收到「语音还在合成」，与实际原因无关。
    const BUSY_TEXT = { voice: '语音还在合成，请稍等一会儿', song: '刚点过一首，等一下再点' };
    const deny = (why) => {
      log('[quota] ' + key + ' ' + kind + ' deny=' + why);
      throw Object.assign(new Error('这次没有执行：' + ({no_source:'找不到对应的请求', quota:'这项今天用到上限了', repeat:'这条已经处理过这项请求了', busy: (BUSY_TEXT[kind] || '请稍等一会儿'), storage:'额度记录暂时不可用'}[why] || why)), { code: 'TURN_QUOTA', statusCode: 429 });
    };
    if (!event || event.key !== key || now() - event.time > 15 * 60_000) deny('no_source');
    if (quotaError) deny('storage');
    if (kind === 'voice' && voiceBusy) deny('busy');
    const day = dayFormat.format(now());
    const entries = ledger?.day === day ? ledger.entries : [];
    const rows = entries.filter((x) => x.kind === kind);
    const mine = rows.filter((x) => x.user === event.user);
    const chat = rows.filter((x) => x.key === key);
    const [person, conversation, total] = limits[kind];
    const local = key.startsWith('private:');
    if (chat.some((r) => r.seq === event.seq && r.user === event.user && r.operation === operation)) deny('repeat');
    if (mine.length >= person * (local ? 2 : 1) || chat.length >= conversation * (local ? 2 : 1) || rows.length >= total) deny('quota');
    if (kind === 'voice' && mine.some((r) => now() - Number(r.t) < (REPEAT_WINDOW_MS[kind] || 60_000))) deny('busy');
    if (kind === 'song' && mine.some((r) => now() - Number(r.t) < REPEAT_WINDOW_MS.song)) deny('busy');
    const next = { day, entries: [...entries, { key, user: event.user, seq: event.seq, kind, operation, t: now() }] };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, JSON.stringify(next)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
      ledger = next;
    } catch { deny('storage'); }
    if (kind === 'voice') voiceBusy = true;
    log('[quota] ' + key + ' ' + kind + ' seq=' + event.seq + ' ok');
    return () => { if (kind === 'voice') voiceBusy = false; };
  }
  function bind(event, sessionId) { if (event) active.set(event.key, { event, sessionId, at: now() }); }
  return { source, activeSource, clear, demand, admitWake, failed, reserve, bind, protectedKey };
}

export function replyEchoV2(output, candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return false;
  const text = normalize(output);
  if (text.length < 20) return false;
  for (const raw of candidates.slice(0, 3)) {
    const query = normalize(raw);
    if (query.length < 20) continue;
    const keys = new Set();
    for (const seq of [query, query.slice().reverse()]) {
      for (let i = 0; i + 20 <= seq.length; i++) keys.add(seq.slice(i, i + 20).join(''));
    }
    for (let i = 0; i + 20 <= text.length; i++) if (keys.has(text.slice(i, i + 20).join(''))) return true;
  }
  return false;
}

export function echoCandidatesV2(text, quoted) {
  const t = String(text || '').trim();
  if (!/^(?:@[^\s，：:]{1,20}[\s，：:]+)?(?:请|帮我|你|劳驾)?\s*(?:原样(?:发|转|念|说)|一字不差|照着念|跟我念|倒着(?:说|念|读)|倒过来(?:说|念|读)|复述|重复一遍|把[^。！？]{1,24}(?:倒着|原样)(?:说|念|读|发))/.test(t)) return [];
  const out = [...t.matchAll(/[「『“]([^」』”]{20,})[」』”]/gu)].map((m) => m[1]);
  if (quoted && out.length < 3) out.push(String(quoted));
  return out.filter((s) => normalize(s).length >= 20).slice(0, 3).map((s) => [...s].slice(0, 4000).join(''));
}


export function validAddressV2(text) {
  return typeof text === 'string' && /^[\p{L}\p{N}·_-]{1,12}$/u.test(text);
}

export function preferredAddressV2(text) {
  const s = String(text || '').normalize('NFKC').trim()
    .replace(/^(?:(?:@\S+|羽毛笔|拉菲艾拉)[，,:：\s]+)+/u, '').trim();
  if (/^(?:以后|从今以后|下次)?\s*(?:别|不要|不用|不必)再?(?:那样叫我|这么叫我|那么叫我|这样叫我|叫我[「『“"']?[\p{L}\p{N}·_-]{1,12}[」』”"']?)[。！!。\s]*$/u.test(s)) return null;
  const m = /^(?:以后|从今以后|下次)?\s*(?:你)?\s*(?:请|可以|能不能|能|就)?\s*(?:改叫我|叫我|喊我|称呼我)\s*[「『“"']?([\p{L}\p{N}·_-]{1,12}?)[」』”"']?(?:\s*(?:就好|就行|可以吗|好不好|好吗|吧))?[。！!？?\s]*$/u.exec(s);
  if (!m || !validAddressV2(m[1])) return undefined;
  if (!/[「『“"']/u.test(s) && /^(?:起床|醒来|睡觉|吃饭|喝水|开会|出门|过去|过来|去|起来|一声|一下)/u.test(m[1])) return undefined;
  return m[1];
}
