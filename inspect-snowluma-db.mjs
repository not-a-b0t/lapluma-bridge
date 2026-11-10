import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/SnowLuma-v2.2.0-win-x64/data/2221214609/messages.db', { readOnly: true })
const tables = db.prepare("select name from sqlite_master where type='table'").all().map(t=>t.name)
console.log('tables:', tables.join(','))
for (const t of tables) {
  try {
    const cols = db.prepare(`pragma table_info(${t})`).all().map(c=>c.name)
    const cnt = db.prepare(`select count(*) c from ${t}`).get().c
    console.log(`\n== ${t} (${cnt}) cols=${cols.join(',')}`)
    if (cnt > 0) {
      const rows = db.prepare(`select * from ${t} order by rowid desc limit 2`).all()
      for (const r of rows) { const s=JSON.stringify(r); console.log('  ', s.slice(0, 300)) }
    }
  } catch(e) { console.log('  ERR', e.message) }
}
db.close()
