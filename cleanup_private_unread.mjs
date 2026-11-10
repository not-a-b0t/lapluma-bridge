// One-time cleanup: drop already-answered unread messages for the admin private chat
// so the next agent wake does not re-answer them. Backs up the state file first.
import fs from 'node:fs';

const file = process.argv[2] || 'C:/qq-bridge/state/social-v2.json';
const key = 'private:2372525666';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const st = data?.conversations?.[key];
if (!st) {
  console.error('CONVERSATION_NOT_FOUND ' + key);
  process.exit(2);
}

const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
const removed = [];
const kept = [];
for (const u of Array.isArray(st.unread) ? st.unread : []) {
  const idx = recent.findIndex((m) => m && !m.isSelf && Number(m.seq) === Number(u.seq)
    && (Number(m.time) === Number(u.time) || String(m.plain || m.text || '') === String(u.plain || u.text || '')));
  const answered = idx >= 0 && recent.slice(idx + 1).some((m) => m && m.isSelf);
  const alreadyRead = Number(u.seq) > 0 && Number(u.seq) <= Number(st.lastReadThroughSeq || 0);
  if (answered || alreadyRead) removed.push(u);
  else kept.push(u);
}
st.unread = kept;
const maxRemoved = removed.reduce((max, u) => Math.max(max, Number(u.seq) || 0), 0);
if (maxRemoved > 0 && !kept.some((u) => Number(u.seq) > 0 && Number(u.seq) <= maxRemoved)) {
  st.lastReadThroughSeq = Math.max(Number(st.lastReadThroughSeq) || 0, maxRemoved);
}
if (Array.isArray(st.pendingWakeReasons)) {
  st.pendingWakeReasons = st.pendingWakeReasons.filter((r) => !(r && Number(r.seq) > 0 && Number(r.seq) <= maxRemoved));
}
fs.copyFileSync(file, `${file}.bak_unread_cleanup_${stamp}`);
fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
console.log('CLEANED ' + key + ' removed=' + removed.length + ' kept=' + kept.length
  + ' maxRemoved=' + maxRemoved + ' lastReadThroughSeq=' + st.lastReadThroughSeq);
