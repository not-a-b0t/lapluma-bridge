// Send a QQ private message to the owner through SnowLuma's OneBot HTTP API (runs on the server).
// Usage: node notify-qq.mjs "<text>"
const TOKEN = 'YWjHQya9c4aK-v8ZhU9ZS07RI0FTZ_J8wtPSlentm34'
const OWNER = 2372525666
const args = process.argv.slice(2)
const bb = args[0] === '--b64' ? Buffer.from(args[1] ?? '', 'base64').toString('utf8') : args.join(' ')
const text = bb || '(empty)'
const response = await fetch('http://127.0.0.1:3000/send_private_msg', {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ user_id: OWNER, message: text }),
})
const body = await response.text()
console.log(response.status, body.slice(0, 300))
