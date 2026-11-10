// Apply the superagent QQ-command patch to bridge.js on the server.
// Usage: node patch-bridge.mjs [path]
import fs from 'node:fs'

const file = process.argv[2] ?? 'C:/qq-bridge/src/bridge.js'
const backup = file + '.bak_superagent'

const HELPERS = `
// ===== superagent 命令通道（仅管理员私聊）=====
const SUPERAGENT_ENDPOINT = 'http://127.0.0.1:19885';
const SUPERAGENT_TOKEN_FILE = 'C:\\\\qq-bridge\\\\state\\\\superagent-token.txt';
const SUPERAGENT_CHAT_MS = 30 * 60 * 1000;
let superagentChatUntil = 0;
function superagentToken() { try { return fs.readFileSync(SUPERAGENT_TOKEN_FILE, 'utf8').trim(); } catch { return ''; } }
async function superagentDispatch(task) {
  const token = superagentToken();
  if (!token) throw new Error('superagent token missing');
  const res = await fetch(SUPERAGENT_ENDPOINT + '/dispatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-manual-token': token },
    body: JSON.stringify({ text: task }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + body.slice(0, 200));
  return JSON.parse(body);
}
function superagentInput(event) {
  const parts = [];
  for (const seg of event?.message ?? []) if (seg?.type === 'text') parts.push(String(seg?.data?.text ?? ''));
  return parts.join(' ').trim();
}
// Returns true when the message was consumed and must not reach the AI pipeline.
async function handleSuperagentPrivate(event, cfg, send) {
  const userId = String(event?.user_id ?? '');
  if (!userId || userId !== String(cfg.ownerQQ ?? '')) return false;
  const input = superagentInput(event);
  if (!input) return false;
  const sa = /^\\/sa\\s+([\\s\\S]+)$/i.exec(input);
  if (sa) {
    try {
      const result = await superagentDispatch(sa[1].trim());
      await send('已派单 ✅\\n触发 id：' + String(result?.id ?? '') + '\\n状态：' + String(result?.result ?? ''));
    } catch (error) {
      await send('派单失败：' + String(error?.message ?? error).slice(0, 160));
    }
    return true;
  }
  const chat = /^\\/chat\\s+(on|off|status)$/i.exec(input);
  if (chat) {
    const action = chat[1].toLowerCase();
    if (action === 'on') { superagentChatUntil = Date.now() + SUPERAGENT_CHAT_MS; await send('临时对话已开启（30 分钟）\\n/chat off 可立即切回'); }
    else if (action === 'off') { superagentChatUntil = 0; await send('已切回静默模式\\n/sa 派单 · /chat on 临时对话'); }
    else { const left = superagentChatUntil > Date.now() ? Math.ceil((superagentChatUntil - Date.now()) / 60000) : 0; await send(left ? ('临时对话中，剩余 ' + left + ' 分钟') : '当前静默模式'); }
    return true;
  }
  if (superagentChatUntil > Date.now()) return false;
  await send('私聊已静默 🙈\\n· /sa <任务> 派单给 superagent\\n· /chat on 开启 30 分钟临时对话\\n· /chat off 立即切回');
  return true;
}
`

const ANCHOR_DEF = 'async function handleIncoming(kind, id, event, cfg) {'
const ANCHOR_SELF = "    if (String(event?.user_id ?? '') === String(event?.self_id ?? '')) return;"
const ANCHOR_CALL = "    try { await handleIncoming('private', event.user_id, event, cfg); } catch (error) { log('处理私聊消息出错:', error?.message ?? error); }"
const HOOK = `    try {
      if (await handleSuperagentPrivate(event, cfg, (value) => bot.sendPrivateMessage(event.user_id, text(value)))) return;
    } catch (error) { log('superagent 命令处理出错:', error?.message ?? error); }
`

const source = fs.readFileSync(file, 'utf8')
if (source.includes('superagentDispatch')) {
  console.log('ALREADY_PATCHED')
  process.exit(0)
}
for (const [name, anchor] of [['def', ANCHOR_DEF], ['self', ANCHOR_SELF], ['call', ANCHOR_CALL]]) {
  const count = source.split(anchor).length - 1
  if (count !== 1) {
    console.error(`ANCHOR_${name}_COUNT=${count}`)
    process.exit(2)
  }
}
let patched = source
  .replace(ANCHOR_DEF, HELPERS.trimStart() + ANCHOR_DEF)
  .replace(ANCHOR_SELF, ANCHOR_SELF + '\n' + HOOK.trimEnd())
if (!patched.includes('superagentDispatch') || !patched.includes('handleSuperagentPrivate(event, cfg')) {
  console.error('PATCH_VERIFY_FAILED')
  process.exit(3)
}
if (!fs.existsSync(backup)) fs.copyFileSync(file, backup)
fs.writeFileSync(file, patched, { encoding: 'utf8' })
console.log('PATCHED ' + file + ' (backup ' + backup + ')')
