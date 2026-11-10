// 双通道：@ 的短消息走 ymb 直连（约 2 秒），复杂情况仍由 DSH agent 处理
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

if (!t.includes('fastReplyEligibleV2')) {
  const helpers = `
  // ── 快速通道：短消息 @ 直接调 ymb，不进 DSH agent（省掉 65 工具 schema + 长历史 + 多步循环） ──
  let fastPersonaCache = null;
  function fastPersonaV2() {
    if (fastPersonaCache != null) return fastPersonaCache;
    try {
      fastPersonaCache = fs.readFileSync(path.join(ROOT, 'fast-persona.md'), 'utf8').trim();
    } catch {
      fastPersonaCache = '你是明日方舟的干员羽毛笔，说话短、语气慢、别用 AI 腔。只输出要发到 QQ 的话。';
    }
    return fastPersonaCache;
  }
  function fastProviderKeyV2() {
    if (process.env.YMB_API_KEY) return process.env.YMB_API_KEY;
    try {
      const yml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
      const m = /YMB_API_KEY:\\s*(\\S+)/.exec(yml);
      if (m) return m[1].trim();
    } catch {}
    return '';
  }
  function fastReplyEligibleV2(key, reason) {
    if (cfg.socialV2?.fastReply?.enabled === false) return false;
    if (!/^(atMention|nameMention|question)/.test(String(reason ?? ''))) return false;
    const st = getSocialV2State(key);
    const last = (st.recentMessages || []).filter((m) => !m.isSelf && !m.biliBrief).slice(-1)[0];
    if (!last) return false;
    const text = String(last.plain || last.text || '');
    if (!text.trim()) return false;
    if (text.length > (Number(cfg.socialV2?.fastReply?.maxChars) || 200)) return false;
    if (last.hasMedia || last.hasForward) return false;
    if (/https?:\\/\\/|b23\\.tv|BV[0-9A-Za-z]{10}|bilibili\\.com/i.test(text)) return false;
    return true;
  }
  async function fastReplyV2(key, reason) {
    const started = Date.now();
    const st = getSocialV2State(key);
    const key2 = fastProviderKeyV2();
    if (!key2) { log('[fast] 缺少 YMB_API_KEY，回退 agent'); return false; }
    const model = String(cfg.socialV2?.fastReply?.model || 'deepseek-v4.1-flash');
    const base = String(cfg.socialV2?.fastReply?.baseUrl || 'https://88api.ai/v1').replace(/\\/+$/, '');
    const history = (st.recentMessages || []).filter((m) => !m.biliBrief).slice(-8);
    const lines = history.map((m) => `${m.isSelf ? '羽毛笔' : (m.sender || '群友')}：${String(m.plain || m.text || '').slice(0, 120)}`);
    const stage = affectionStageV2(affectionOfV2(st, key));
    const userPrompt = [
      '最近的聊天记录：',
      ...lines,
      '',
      `现在有人 ${reason.startsWith('atMention') ? '@你' : '叫你'}，你要回一条。当前好感度阶段：${stage.name}。`,
      '只输出要发的话本身，最多两条，每条一行。'
    ].join('\\n');
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key2 },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: fastPersonaV2() },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: Number(cfg.socialV2?.fastReply?.maxTokens) || 180,
        temperature: 0.85
      }),
      signal: AbortSignal.timeout(20000)
    });
    if (!r.ok) { log(`[fast] 模型 HTTP ${r.status}，回退 agent`); return false; }
    const j = await r.json();
    let out = String(j?.choices?.[0]?.message?.content || '').trim();
    out = out.replace(/^["“」『]+|["“」』]+$/g, '').trim();
    if (!out) { log('[fast] 空回复，回退 agent'); return false; }
    const parts = out.split(/\\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 2);
    for (let i = 0; i < parts.length; i += 1) {
      if (i) await sleep(600 + Math.floor(Math.random() * 900));
      sendToQQ(key, parts[i]);
      st.recentMessages.push({ seq: (st.lastUnreadSeq || 0) + 1, messageId: null, sender: '羽毛笔', userId: null, text: parts[i], plain: parts[i], tail: parts[i].slice(-200), quoteTargetIsSelf: false, isOwner: false, isSelf: true, media: [], hasMedia: false, forwardIds: [], hasForward: false, time: Date.now() });
    }
    st.lastAiReplyAt = Date.now();
    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
    if (st.recentMessages.length > recentLimit) st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
    saveSocialV2State();
    log(`[fast] ${key} ${reason} 直连回复 ${parts.length} 条，${Date.now() - started}ms`);
    return true;
  }

`;
  const defAnchor = '  function scheduleWakeV2(key, reason) {';
  if (!t.includes(defAnchor)) { console.log('MISS def'); process.exit(1); }
  t = t.replace(defAnchor, helpers + '  function scheduleAgentWakeV2(key, reason) {');

  const wrapper = `  // 快速通道入口：短消息 @ 先走 ymb 直连，失败/复杂情况再落到 agent
  function scheduleWakeV2(key, reason) {
    try {
      if (fastReplyEligibleV2(key, reason)) {
        void fastReplyV2(key, reason)
          .then((ok) => { if (!ok) scheduleAgentWakeV2(key, reason); })
          .catch((e) => { log('[fast] 异常：' + (e?.message ?? e)); scheduleAgentWakeV2(key, reason); });
        return;
      }
    } catch (e) { log('[fast] 判定异常：' + (e?.message ?? e)); }
    scheduleAgentWakeV2(key, reason);
  }

`;
  t = t.replace(helpers + '  function scheduleAgentWakeV2(key, reason) {', helpers + wrapper + '  function scheduleAgentWakeV2(key, reason) {');
  console.log('fast path inserted');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_fastpath', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('written, len', t.length);
} else console.log('no change');
