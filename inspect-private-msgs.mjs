import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/SnowLuma-v2.2.0-win-x64/data/2221214609/messages.db', { readOnly: true })
const rows = db.prepare("select timestamp, private_direction, event_name, client_sequence, data from messages where is_group=0 and session_id=2372525666 order by timestamp desc limit 12").all()
for (const r of rows) {
  const d = new Date(Number(r.timestamp)*1000)
  let txt = ''
  try { const j = JSON.parse(String(r.data)); txt = (j.message||[]).map(s=>s?.data?.text||('['+s?.type+']')).join(' ') } catch {}
  console.log(d.toLocaleString('zh-CN',{hour12:false}), 'dir=', r.private_direction, 'seq=', r.client_sequence, 'event=', r.event_name, '|', txt.slice(0,70))
}
const max = db.prepare("select max(timestamp) m from messages where is_group=0 and session_id=2372525666").get()
console.log('max private ts=', max.m, new Date(Number(max.m)*1000).toLocaleString('zh-CN',{hour12:false}))
db.close()
