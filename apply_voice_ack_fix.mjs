// Song duplicate fix: a successful qq_send_voice for a song acknowledges the unread
// request it answered, so the next agent wake does not sing it again. Also record
// voice self messages with a `time` field so read/dedup logic can see them.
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

replaceOnce(
  'voice-ack-target',
  /(            const sent = await sendVoiceForV2\(key, body\.voice \?\? body\.file, \{)/,
  `            // 点歌请求：先记住当前要回答的 seq（合成可能几十秒，期间新消息不能被误标已答）\n            const voiceAckSeq = Number(((getSocialV2State(key).recentMessages || []).filter((m) => m && !m.isSelf && !m.biliBrief).slice(-1)[0] || {}).seq) || 0;\n$1`
);

replaceOnce(
  'voice-ack-after-send',
  /(            sendJson\(\{\r?\n              ok: true,\r?\n              key,\r?\n              messageId: sent\.messageId,)/,
  `            // 唱完这首歌就把对应的未读标读，避免下一次 agent 醒来把同一首点歌再唱一遍\n            if ((/^sing[:：]/i.test(rawVoice) || /^羽毛笔-翻唱-/.test(path.basename(sent.file))) && voiceAckSeq > 0) {\n              const st = getSocialV2State(key);\n              const marked = acknowledgeMessagesV2(st, voiceAckSeq);\n              if (marked > 0) {\n                log(\`[voice] \${key} 点歌已答至 seq\${voiceAckSeq}，未读摘除 \${marked} 条\`);\n                saveSocialV2State();\n              }\n            }\n$1`
);

replaceOnce(
  'voice-entry-time',
  /(      at: Date\.now\(\)\r?\n    \};\r?\n)(    st\.recentMessages\.push\(entry\);)/,
  '$1    entry.time = entry.at;\n$2'
);

if (t === before) {
  console.error('NO_CHANGE');
  process.exit(3);
}
if (!t.includes('voiceAckSeq') || !t.includes('点歌已答至') || !t.includes('entry.time = entry.at;')) {
  console.error('VERIFY_FAILED');
  process.exit(4);
}

fs.copyFileSync(file, `${file}.bak_voice_ack_${stamp}`);
fs.writeFileSync(file, t, 'utf8');
console.log('PATCHED ' + file);
console.log('backup ' + `${file}.bak_voice_ack_${stamp}`);
