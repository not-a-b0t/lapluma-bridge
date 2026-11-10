// 验证服务器 Node 的 node:sqlite 是否自带 FTS5（trigram 中文子串 + LIKE 兜底）
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec("CREATE VIRTUAL TABLE t USING fts5(text, tokenize='trigram')")
db.exec("INSERT INTO t(text) VALUES ('还记得冰块的事情吗'), ('今天去买冰块'), ('B站视频看完了')")
const q = db.prepare('SELECT rowid, text FROM t WHERE t MATCH ? ORDER BY rank')
console.log('FTS5 trigram 查询「还记得」:', q.all('还记得').map((r) => r.text))
console.log('FTS5 trigram 查询「B站视频」:', q.all('B站视频').map((r) => r.text))
const like = db.prepare('SELECT text FROM t WHERE text LIKE ?')
console.log('LIKE 查询「冰块」:', like.all('%冰块%').map((r) => r.text))
console.log('node', process.version)
