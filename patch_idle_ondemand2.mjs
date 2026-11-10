import fs from 'node:fs';

// ---------- A) bridge：空闲唤醒短路 ----------
const bp = 'C:/qq-bridge/src/bridge.js';
let b = fs.readFileSync(bp, 'utf8');
const beforeB = b;
if (!b.includes('[idle-skip]')) {
  const marker = /(async function sendWakePromptV2\(key, reason\) \{[\s\S]{0,400}?const st = getSocialV2State\(key\);)(\r?\n)(\s*\/\/ 防重入)/;
  if (marker.test(b)) {
    const insert = `$1$2    // 空闲唤醒短路：probability / replyCheck 且无未读、无挂起想法时，不唤醒模型。\r\n    // 只短路这两类；proactiveCheck 保留，否则她再也不会主动开口。\r\n    {\r\n      const baseReason = String(reason ?? '').split('@')[0].split(':')[0];\r\n      if ((baseReason === 'probability' || baseReason === 'replyCheck') && cfg.socialV2?.idleSkip !== false) {\r\n        const nowMs = Date.now();\r\n        const hasUnread = Array.isArray(st.unread) && st.unread.length > 0;\r\n        const hasThought = Array.isArray(st.pendingThoughts)\r\n          && st.pendingThoughts.some((x) => x && (!x.expiresAtMs || Number(x.expiresAtMs) > nowMs));\r\n        if (!hasUnread && !hasThought) {\r\n          if (Array.isArray(st.pendingThoughts)) {\r\n            st.pendingThoughts = st.pendingThoughts.filter((x) => x && (!x.expiresAtMs || Number(x.expiresAtMs) > nowMs));\r\n          }\r\n          saveSocialV2State();\r\n          log(\`[idle-skip] \${key} 无未读/无挂起想法，跳过模型唤醒（\${reason}）\`);\r\n          return;\r\n        }\r\n      }\r\n    }$2$3`;
    b = b.replace(marker, insert);
    fs.writeFileSync(bp + '.bak_idleskip', beforeB, 'utf8');
    fs.writeFileSync(bp, b, 'utf8');
    console.log('bridge: idle-skip inserted');
  } else console.log('bridge: anchor missing');
} else console.log('bridge: already patched');

// ---------- B) MCP 工具描述 ----------
const mp = 'C:/qq-bridge/src/mcp-snowluma-safe.js';
let m = fs.readFileSync(mp, 'utf8');
const beforeM = m;
const ON_DEMAND = ['qq_get_prompt', 'qq_get_forward_msg', 'qq_get_self_image', 'qq_list_groups', 'qq_list_voices', 'qq_memory_query', 'qq_social_state', 'qq_slang_query', 'qq_get_group_members', 'qq_get_active_members', 'qq_get_group_history', 'qq_get_message_detail', 'qq_report_feedback'];
const MEDIA_GATED = ['qq_get_message_images', 'qq_video_frames', 'qq_transcribe_voice'];
const NOTE = '（按需调用：只在用户明确要求或确有必要时用一次，不要为确认而重复调用。）';
const MEDIA_NOTE = '（按需调用：只在用户发来对应媒体、或你确实需要查看内容时调用。）';
let changed = 0;
for (const name of ON_DEMAND.concat(MEDIA_GATED)) {
  const note = MEDIA_GATED.includes(name) ? MEDIA_NOTE : NOTE;
  const re = new RegExp(`(server\\.tool\\(\\s*'${name}',\\s*')((?:[^'\\\\]|\\\\.)*)(')`);
  if (re.test(m)) {
    m = m.replace(re, (mm, p1, desc, p3) => (desc.includes('按需调用') ? mm : p1 + desc + note + p3));
    changed += 1;
  } else console.log('mcp: not found', name);
}
console.log('mcp annotated:', changed);
if (m !== beforeM) { fs.writeFileSync(mp + '.bak_ondemand', beforeM, 'utf8'); fs.writeFileSync(mp, m, 'utf8'); }
