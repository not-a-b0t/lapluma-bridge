import fs from 'node:fs'
import zlib from 'node:zlib'

const f = 'C:\\Users\\Administrator\\.dsh\\sessions\\--C-qq-bridge-state-agents--\\session-eb3c86b7-2178-4acc-a501-2c6583659943\\session.v4.jsonl.zstd'
const buf = fs.readFileSync(f)
const starts = []
for (let i = 0; i <= buf.length - 4; i++) {
  if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i)
}
let text = ''
for (let k = 0; k < starts.length; k++) {
  try { text += zlib.zstdDecompressSync(buf.subarray(starts[k], k + 1 < starts.length ? starts[k + 1] : buf.length)).toString('utf8') } catch {}
}
const lines = text.split('\n').filter(Boolean)
console.log('events=', lines.length)
const at = text.lastIndexOf('【系统补充】')
console.log('补充 at', at, 'of', text.length)
if (at >= 0) console.log(text.slice(at, at + 700).replace(/\\n/g, ' '))
// 最后几条 assistant 文本
const tail = lines.slice(-25)
for (const line of tail) {
  let o; try { o = JSON.parse(line) } catch { continue }
  if (o.type === 'assistant/message') {
    const s = JSON.stringify(o.data?.message?.content ?? '').slice(0, 500)
    console.log('\n--- assistant @' + new Date(o.time).toLocaleString('zh-CN', { hour12: false }) + '\n' + s)
  } else if (o.type === 'step/start' || o.type === 'turn/start' || o.type === 'error') {
    console.log('\n--- ' + o.type + ' @' + new Date(o.time).toLocaleString('zh-CN', { hour12: false }) + ' ' + JSON.stringify(o.data).slice(0, 200))
  }
}
