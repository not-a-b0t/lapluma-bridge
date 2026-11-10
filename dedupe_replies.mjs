// 更强的防重复：
// 1) 发送前近似去重（自己最近 8 条、1 小时内、去标点后 bigram 相似度 ≥0.75 就不发）
// 2) 快速通道 prompt 里列出"你刚说过的话"
// 3) agent 唤醒交接块扩展到所有渠道的自身发言
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 去重工具 + sendToQQ 拦截
if (!t.includes('function shouldSkipDuplicateV2')) {
  const helpers = `
  // ── 防重复：发送前和自己最近说过的话做近似比对 ────────────────────────────
  function normForDedupeV2(s) {
    return String(s || '').replace(/[\\s\\p{P}\\p{S}]/gu, '').toLowerCase();
  }
  function bigramSetV2(s) {
    const out = new Set();
    for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
    return out;
  }
  function nearDuplicateV2(a, b) {
    if (!a || !b) return false;
    const A = bigramSetV2(a);
    const B = bigramSetV2(b);
    if (!A.size || !B.size) return a === b;
    let inter = 0;
    for (const x of A) if (B.has(x)) inter += 1;
    return inter / Math.min(A.size, B.size) >= 0.75;
  }
  function shouldSkipDuplicateV2(key, part) {
    try {
      const norm = normForDedupeV2(part);
      if (norm.length < 8) return false;
      const st = getSocialV2State(key);
      const now = Date.now();
      const recent = (st.recentMessages || [])
        .filter((m) => m && m.isSelf && now - Number(m.time || 0) < 60 * 60 * 1000)
        .slice(-8);
      for (const m of recent) {
        const prev = normForDedupeV2(m.plain || m.text || '');
        if (prev.length < 8) continue;
        if (nearDuplicateV2(norm, prev)) {
          log('[dedupe] ' + key + ' 跳过近似重复：' + String(part).slice(0, 40));
          return true;
        }
      }
    } catch {}
    return false;
  }
`;
  const a = '  function sendToQQ(key, msg) {';
  if (t.includes(a)) { t = t.replace(a, helpers + '\n' + a); done.push('dedupe-helpers'); }
}

const a2 = "    for (const part of parts) {\n      sendChain = sendChain";
if (t.includes(a2) && !t.includes('shouldSkipDuplicateV2(key, part)')) {
  t = t.replace(a2, "    for (const part of parts) {\n      if (shouldSkipDuplicateV2(key, part)) continue;\n      sendChain = sendChain");
  done.push('sender-guard');
}

// 2) 快速通道 prompt：列出刚说过的话
const a3 = "    const stage = affectionStageV2(affectionOfV2(st, key));";
if (t.includes(a3) && !t.includes('你刚说过的话（不要重复）')) {
  t = t.replace(a3, `    const recentSelfLines = (st.recentMessages || [])
      .filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 30 * 60 * 1000)
      .slice(-3)
      .map((m) => '- ' + String(m.plain || m.text || '').slice(0, 60));
` + a3);
  done.push('fast-recent-self');
}

const a4 = "'只输出要发的话本身，最多两条，每条一行。'";
if (t.includes(a4) && !t.includes('你刚说过的话（不要重复）')) {
  t = t.replace(a4, "'你刚说过的话（不要重复）：' + (recentSelfLines.length ? '\\n' + recentSelfLines.join('\\n') : '（无）'), " + a4);
  done.push('fast-prompt-block');
}

// 3) agent 交接块：包含所有渠道的自身发言（最近 10 分钟）
const oldFn = `      const recent = (st.recentMessages || [])
        .filter((m) => m && m.isSelf && m.viaFast && Date.now() - Number(m.time || 0) < 30 * 60 * 1000)
        .slice(-4);`;
const newFn = `      const recent = (st.recentMessages || [])
        .filter((m) => m && m.isSelf && Date.now() - Number(m.time || 0) < 30 * 60 * 1000)
        .slice(-5);`;
if (t.includes(oldFn)) { t = t.replace(oldFn, newFn); done.push('handoff-all-self'); }
if (t.includes('【快速通道交接】')) {
  t = t.replace('【快速通道交接】你刚才已经用快速通道回过这些内容：', '【刚才已经说过】你最近已经回过这些内容（可能来自快速通道或完整形态）：');
  done.push('handoff-wording');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_dedupe', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
