import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
const dir = path.join(os.homedir(), '.dsh', 'sessions', '--C-Users-User-Documents-deepseek-harness-default-workspace--')
console.log('dir exists:', fs.existsSync(dir))
for (const d of fs.readdirSync(dir).slice(0, 6)) {
  const f = path.join(dir, d, 'session.v4.jsonl.zstd')
  if (!fs.existsSync(f)) { console.log(d, 'no file'); continue }
  const buf = fs.readFileSync(f)
  const magic = (i) => buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd
  const starts = []
  for (let i = buf.length - 4; i >= 0 && starts.length < 6; i--) if (magic(i)) starts.unshift(i)
  let text = ''
  let ok = 0
  for (let k = 0; k < starts.length; k++) {
    const end = k + 1 < starts.length ? starts[k + 1] : buf.length
    try { text += zlib.zstdDecompressSync(buf.subarray(starts[k], end)).toString('utf8'); ok++ } catch {}
  }
  const lines = text.split('\n').filter(Boolean)
  const userLines = lines.filter((l) => l.includes('"user/message"'))
  console.log(d.slice(0, 20), 'size=', buf.length, 'frames=', starts.length, 'okFrames=', ok, 'lines=', lines.length, 'userLines=', userLines.length)
  if (userLines.length) {
    const o = JSON.parse(userLines[userLines.length - 1])
    const parts = o?.data?.message?.content
    console.log('   last user text:', JSON.stringify(String(Array.isArray(parts) ? parts.filter(p => p?.type === 'text').map(p => p.text).join(' ') : parts).slice(0, 120)))
  }
}
