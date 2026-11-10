// Apply the private-chat mode change to the live bridge.
// - non-command owner private messages fall through to the normal pipeline
// - default path = fast channel (reserved2 fastReply)
// - /chat on forces the owner private session through the full DSH agent
import fs from 'node:fs';

const file = process.argv[2] || 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(file, 'utf8');
const before = t;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function replaceOnce(name, re, repl) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  const matches = [...t.matchAll(new RegExp(re.source, flags))];
  if (matches.length !== 1) {
    console.error(`ANCHOR_${name}_COUNT=${matches.length}`);
    process.exit(2);
  }
  t = t.replace(re, repl);
}

const NEW_FN = `async function handleSuperagentPrivate(event, cfg, send) {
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
    if (action === 'on') { superagentChatUntil = Date.now() + SUPERAGENT_CHAT_MS; await send('完整模式已开启（30 分钟）\\n/chat off 可切回快速通道'); }
    else if (action === 'off') { superagentChatUntil = 0; await send('已切回快速通道\\n/sa 派单 · /chat on 完整模式'); }
    else { const left = superagentChatUntil > Date.now() ? Math.ceil((superagentChatUntil - Date.now()) / 60000) : 0; await send(left ? ('完整模式中，剩余 ' + left + ' 分钟') : '当前快速通道（默认）'); }
    return true;
  }
  // 非命令私聊默认交给正常管线：短消息走快速通道；/chat on 期间由 fastReplyEligibleV2 强制完整模式。
  return false;
}
`;

replaceOnce(
  'handler',
  /async function handleSuperagentPrivate\(event, cfg, send\) \{[\s\S]*?\n\}\r?\n(?=async function handleIncoming\()/,
  NEW_FN
);

replaceOnce(
  'fasteligible',
  /(function fastReplyEligibleV2\(key, reason\) \{\r?\n)/,
  '$1    // /chat on 的 owner 私聊强制完整模式（agent），不抢快速通道\n    if (String(key) === \'private:\' + String(cfg.ownerQQ ?? \'\') && superagentChatUntil > Date.now()) return false;\n'
);

if (t === before) {
  console.error('NO_CHANGE');
  process.exit(3);
}
if (!t.includes('完整模式已开启') || !t.includes('superagentChatUntil > Date.now()) return false')) {
  console.error('VERIFY_FAILED');
  process.exit(4);
}

fs.copyFileSync(file, `${file}.bak_private_chat_mode_${stamp}`);
fs.writeFileSync(file, t, 'utf8');
console.log('PATCHED ' + file);
console.log('backup ' + `${file}.bak_private_chat_mode_${stamp}`);
