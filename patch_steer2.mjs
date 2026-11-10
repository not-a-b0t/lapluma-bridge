// steer 中途消息 + 收紧回合纪律（不硬砍工具，只减少重复拉取）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) steer 函数
if (!t.includes('function scheduleSteerV2')) {
  const fn = `
  // ── 中途插话推进当前回合：不额外调用工具，也不重复拉上下文 ──────────────
  const steerQueues = new Map();
  function scheduleSteerV2(key, st) {
    try {
      const pending = Array.isArray(st.unread) ? st.unread.slice(-3) : [];
      if (!pending.length) return;
      const q = steerQueues.get(key) || { items: [], timer: null };
      for (const m of pending) {
        const label = m && m.isSelf ? '羽毛笔' : (m?.sender || '群友');
        const text = String(m?.plain || m?.text || '').slice(0, 200);
        if (!text) continue;
        if (!q.items.some((x) => x.seq === m.seq)) q.items.push({ seq: m.seq, line: label + '：' + text });
      }
      if (!q.items.length) return;
      if (q.timer) clearTimeout(q.timer);
      q.timer = setTimeout(async () => {
        const items = q.items.splice(0);
        if (!items.length) return;
        try {
          const sid = await ensureSession(key);
          const content = '【新消息（本回合中途到达）】\\n' + items.map((x) => '- ' + x.line).join('\\n')
            + '\\n需要的话在本回合一起回；不需要就直接收尾，不要再查一遍未读。';
          await api.sessions.prompt({ sessionId: sid, mode: 'steer', content });
          log('[steer] ' + key + ' 已把 ' + items.length + ' 条中途消息推给当前回合');
        } catch (error) {
          log('[steer] 推送失败：' + (error?.message ?? error));
        }
      }, 2000);
      q.timer.unref?.();
      steerQueues.set(key, q);
    } catch {}
  }
`;
  const anchor = '  function replayPendingWakeReasonsV2(';
  if (t.includes(anchor)) { t = t.replace(anchor, fn + '\n' + anchor); done.push('steer-fn'); }
}

// 2) 繁忙分支：记录暂存之后、return 之前插入 steer
if (!t.includes('scheduleSteerV2(key, st);')) {
  const re = /(\[reserved2\] 会话繁忙，暂存唤醒原因[^\n]*\n)(\s*)return;/;
  if (re.test(t)) {
    t = t.replace(re, (m, head, indent) => head + indent + 'scheduleSteerV2(key, st);\n' + indent + 'return;');
    done.push('steer-call');
  }
}

// 3) 回合纪律替换（宽松匹配）
if (!t.includes('每回合最多 4 次工具调用')) {
  const re2 = /const turnDisciplineLine = '【回合纪律】[\s\S]*?\\\\n\\\\n';/;
  const newDisc = "const turnDisciplineLine = '【回合纪律】本回合的未读已经在快照里，不要为了「再看看」反复调用 qq_get_unread_messages 或 qq_wait_for_messages；回合中途新到的消息会自动以【新消息（本回合中途到达）】推给你，需要就一起回，不需要就直接收尾。每回合最多 4 次工具调用（读消息、发送、等待都算），到 4 次就收尾。回合拖得越久，别人 @ 你时排队越久。\\\\n\\\\n';";
  if (re2.test(t)) { t = t.replace(re2, newDisc); done.push('discipline'); }
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_steer', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
console.log('checks:', {
  steerFn: t.includes('function scheduleSteerV2'),
  steerCall: t.includes('scheduleSteerV2(key, st);'),
  discipline4: t.includes('每回合最多 4 次工具调用')
});
