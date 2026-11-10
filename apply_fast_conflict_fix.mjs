// Fix fast-channel / full-agent conflicts in the admin private chat:
// 1) do not take the fast path while the agent is busy or a wake is pending
// 2) remember the target seq before the model call, and acknowledge every unread
//    message up to that seq (not just the latest one) after a successful fast reply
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
  'busy-guard',
  /(function fastReplyEligibleV2\(key, reason\) \{[\s\S]*?const st = getSocialV2State\(key\);\r?\n)/,
  '$1    // agent 正在跑（或已有待唤醒/排队投递）时不要抢快速通道，否则两边会各回一条、记忆互相打架\n    if (isConversationBusyV2(key, st)) return false;\n'
);

replaceOnce(
  'target-seq',
  /(async function fastReplyV2\(key, reason\) \{\r?\n    const started = Date\.now\(\);\r?\n    const st = getSocialV2State\(key\);\r?\n)/,
  `$1    // 必须在模型调用前取 targetSeq：调用期间新到的消息不能被这次快速回复误标已答\n    const targetSeq = Number((st.recentMessages || []).filter((m) => m && !m.isSelf && !m.biliBrief).slice(-1)[0]?.seq) || 0;\n    const markFastAnswered = () => {\n      if (!targetSeq || !Array.isArray(st.unread)) return;\n      const marked = acknowledgeMessagesV2(st, targetSeq);\n      if (marked > 0) log('[fast] ' + key + ' 已答至 seq' + targetSeq + '，未读摘除 ' + marked + ' 条');\n      if (Array.isArray(st.pendingWakeReasons)) {\n        const pb = st.pendingWakeReasons.length;\n        st.pendingWakeReasons = st.pendingWakeReasons.filter((r) => !(r && Number(r.seq) > 0 && Number(r.seq) <= targetSeq));\n        if (st.pendingWakeReasons.length !== pb) log('[fast] ' + key + ' 已答至 seq' + targetSeq + '，清掉待补发唤醒 ' + (pb - st.pendingWakeReasons.length) + ' 条');\n      }\n    };\n`
);

replaceOnce(
  'sticker-ack',
  /(            st\.lastAiReplyAt = Date\.now\(\);\r?\n            saveSocialV2State\(\);\r?\n            log\('\[fast\] ' \+ key \+ ' 直接发表情 ' \+ pick\.id\);)/,
  '            markFastAnswered();\n$1'
);

replaceOnce(
  'old-ack-block',
  /    \/\/ 这条已经答过了：从 unread 里摘掉，否则下一轮 agent 醒来还会再答一遍（重复回答的根因之一）\r?\n    \{[\s\S]*?\r?\n    \}\r?\n\r?\n    \/\/ 快速通道发表情/,
  '    markFastAnswered();\n\n    // 快速通道发表情'
);

if (t === before) {
  console.error('NO_CHANGE');
  process.exit(3);
}
if (!t.includes('isConversationBusyV2(key, st)) return false;')
  || !t.includes('const targetSeq = Number(')
  || !t.includes('markFastAnswered();')) {
  console.error('VERIFY_FAILED');
  process.exit(4);
}

fs.copyFileSync(file, `${file}.bak_fast_conflict_${stamp}`);
fs.writeFileSync(file, t, 'utf8');
console.log('PATCHED ' + file);
console.log('backup ' + `${file}.bak_fast_conflict_${stamp}`);
