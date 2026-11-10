const fs = require('fs')
const p = 'C:/qq-bridge/fast-persona.md'
let s = fs.readFileSync(p, 'utf8')
const oldNote = '> 本轮没有工具可用：不要承诺发图、发语音、搜索或查资料；被要求这些时用一句话带过，或说等会儿。'
const newNote = '> 本轮没有工具可用。遇到记忆、图片、语音、画图、查资料、提醒、视频这类需要工具的请求时，**只输出 [[AGENT]]**（系统会自动切到完整形态）；不要说自己做不到，也不要编造能力。\n> 不要否认自己做过的事：不确定刚才说过什么，就说「我想想」，不要直接说「不是我」。'
if (s.includes(oldNote)) { s = s.replace(oldNote, newNote); console.log('note replaced') }
else { console.log('note not found, append fallback'); s = newNote + '\n' + s }
fs.writeFileSync(p, s, 'utf8')
console.log('fast-persona updated, bytes=', Buffer.byteLength(s))
