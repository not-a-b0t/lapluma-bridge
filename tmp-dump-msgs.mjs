import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const dbPath = 'C:/SnowLuma-v2.2.0-win-x64/data/2221214609/messages.db';
if (!fs.existsSync(dbPath)) { console.log('MISSING ' + dbPath); process.exit(0); }
const db = new DatabaseSync(dbPath, { readOnly: true });
const since = Math.floor(Date.now() / 1000) - 3600;
const rows = db.prepare('select is_group, session_id, timestamp, data from messages where timestamp > ? order by timestamp asc').all(since);
const utc8 = (s) => new Date((s + 8 * 3600) * 1000).toISOString().slice(11, 19);
const textOf = (d) => {
  try {
    const j = JSON.parse(d);
    const segs = j?.message;
    if (Array.isArray(segs)) return segs.map((s) => {
      const t = s?.type, v = s?.data ?? {};
      if (t === 'text') return v.text ?? '';
      if (t === 'at') return '@' + (v.qq ?? '');
      if (t === 'reply') return '[reply]';
      if (t === 'image') return '[图片]';
      if (t === 'face') return '[表情]';
      if (t === 'mface') return '[表情包]';
      return '[' + t + ']';
    }).join('');
    return j?.raw_message ?? '';
  } catch { return String(d).slice(0, 120); }
};
for (const r of rows) {
  const j = (() => { try { return JSON.parse(r.data); } catch { return {}; } })();
  const who = j?.sender?.card || j?.sender?.nickname || j?.user_id || '?';
  const kind = j?.post_type === 'message_sent' ? 'SENT' : 'RECV';
  console.log(`${utc8(r.timestamp)} ${kind} ${r.is_group ? 'group:' + r.session_id : 'private:' + r.session_id} ${who}: ${textOf(r.data).slice(0, 400)}`);
}
console.log('total ' + rows.length);
