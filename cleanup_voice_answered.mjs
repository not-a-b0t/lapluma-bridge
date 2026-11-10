// One-time cleanup: drop unread point-song requests that already have a later voice reply.
// Keeps newer/unanswered messages and does not advance the read cursor past them.
import fs from 'node:fs';

const file = process.argv[2] || 'C:/qq-bridge/state/social-v2.json';
const keys = ['group:962213854', 'group:902718586'];
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
let totalRemoved = 0;

for (const key of keys) {
  const st = data?.conversations?.[key];
  if (!st) { console.log('SKIP missing ' + key); continue; }
  const recent = Array.isArray(st.recentMessages) ? st.recentMessages : [];
  // 只清“点歌相关”的未读：消息里带歌名/唱/歌，且它和下一条来信之间已经有自我发言。
  // 这样不会因为后面某处有语音就把更早的闲聊未读全部算已答。
  const SONG_RE = /唱|歌|点歌|群青|晴天|雨爱|兰亭序|告白气球|朋友|风雨无阻|鸳鸯戏|热爱105度|念张师/i;
  const answeredSeqs = new Set();
  for (let i = 0; i < recent.length; i++) {
    const u = recent[i];
    if (!u || u.isSelf || !SONG_RE.test(String(u.plain || u.text || ''))) continue;
    let nextIncoming = recent.length;
    for (let j = i + 1; j < recent.length; j++) {
      if (recent[j] && !recent[j].isSelf) { nextIncoming = j; break; }
    }
    const answeredBySelf = recent.slice(i + 1, nextIncoming).some((m) => m && m.isSelf);
    if (answeredBySelf && Number(u.seq) > 0) answeredSeqs.add(Number(u.seq));
  }
  const removed = [];
  const kept = [];
  for (const u of Array.isArray(st.unread) ? st.unread : []) {
    if (answeredSeqs.has(Number(u.seq))) removed.push(u);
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
  totalRemoved += removed.length;
  console.log('CLEANED ' + key + ' removed=' + removed.length + ' kept=' + kept.length
    + ' maxRemoved=' + maxRemoved + ' lastReadThroughSeq=' + st.lastReadThroughSeq);
}

fs.copyFileSync(file, `${file}.bak_voice_cleanup_${stamp}`);
fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
console.log('TOTAL removed=' + totalRemoved + ' backup=' + `${file}.bak_voice_cleanup_${stamp}`);
