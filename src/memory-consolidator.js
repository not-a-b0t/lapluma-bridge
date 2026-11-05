// 记忆整理 agent 的纯逻辑：出题（prompt）、判卷（解析）、入库（合并）。
//
// 为什么不写进 bridge.js：这部分是纯函数（不碰文件系统、不碰会话），能直接单测；
// bridge.js 只负责「什么时候调它、结果存哪、失败怎么回滚」。
//
// 定位：这不是「AI 自己想写什么记忆就写什么」。整理 agent **只被允许做三件事**——
// 合并重复、标记过期、把消息里能直接证实的东西提炼成长期事实。
// 所以 applyConsolidation 里对每条产出都有硬上限与字段白名单：prompt 里说了不算数，
// 代码说了算。

/** 消息里常出现、但绝不能写进记忆注入 prompt 的东西。 */
const SENSITIVE_LIKE = /(密码|口令|token|密钥|secret|api[ _-]?key|cookie|sessionid|身份证|银行卡|手机号|电话|住址|地址[:：]|\d{15,20})/i;

/** 记忆条目的字段白名单：多出来的字段一律丢弃。 */
const TOPIC_FIELDS = ['text', 'pendingQuestion', 'participants'];
const THOUGHT_FIELDS = ['text', 'motivation'];
const IMPRESSION_FIELDS = ['traits', 'preferredName', 'userId'];
const FACT_FIELDS = ['subject', 'fact', 'evidenceCount'];

function cleanText(value, maxLen) {
  return String(value ?? '').trim().slice(0, maxLen);
}

/** 归一化文本用于「是不是同一条」判断：去空白、去标点、小写。 */
function normalizeForCompare(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(/[，。！？、,.!?；;：:「」『』【】（）()《》""'']+/g, '');
}

function pickFields(obj, allowed) {
  const out = {};
  for (const k of allowed) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  }
  return out;
}

/**
 * 把会话当前记忆 + 最近消息拼成整理 agent 的输入。
 * 格式刻意与 live agent 看到的 formatMemoryV2 保持一致，让整理 agent 理解的是同一份语义。
 */
export function buildConsolidationPrompt({
  key,
  messages = [],
  activeTopics = [],
  pendingThoughts = [],
  memberImpressions = {},
  facts = [],
  now = Date.now()
}) {
  const lines = [];
  lines.push('你是「记忆整理员」，只在后台整理一个 QQ 会话的长期记忆。你不聊天、不发消息、不回复群友。');
  lines.push('');
  lines.push('【会话】');
  lines.push(key);
  lines.push('');

  lines.push('【最近消息】');
  if (!messages.length) {
    lines.push('（没有消息）');
  } else {
    messages.forEach((m, i) => {
      if (!m) return;
      const who = m.sender || '未知';
      const text = String(m.text ?? m.plain ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!text) return;
      const self = m.isSelf ? '（你）' : '';
      lines.push(`[${i + 1}] ${who}${self}: ${text}`);
    });
  }
  lines.push('');

  lines.push('【当前记忆】');
  lines.push('进行中的话题：');
  if (!activeTopics.length) lines.push('（无）');
  for (const t of activeTopics) {
    if (!t || !t.text) continue;
    const ago = t.lastMentionAt ? Math.round((now - Number(t.lastMentionAt)) / 60000) : 0;
    lines.push(`- ${t.text}（${ago > 0 ? ago + ' 分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${t.pendingQuestion}` : ''}`);
  }
  lines.push('想说但还没说：');
  if (!pendingThoughts.length) lines.push('（无）');
  for (const t of pendingThoughts) {
    if (!t || !t.text) continue;
    lines.push(`- ${t.text}${t.motivation ? `（${t.motivation}）` : ''}`);
  }
  lines.push('对群友的印象：');
  const names = Object.keys(memberImpressions || {});
  if (!names.length) lines.push('（无）');
  for (const name of names) {
    const im = memberImpressions[name] || {};
    const traits = Array.isArray(im.traits) ? im.traits : [];
    const nick = im.preferredName ? `（爱称：${im.preferredName}）` : '';
    lines.push(`- ${name}${nick}：${traits.join('、') || '暂无'}（互动 ${Number(im.interactionCount) || 0} 次）`);
  }
  lines.push('长期事实：');
  if (!facts.length) lines.push('（无）');
  for (const f of facts) {
    if (!f) continue;
    lines.push(`- ${f.subject}：${f.fact}（证据 ${Number(f.evidenceCount) || 1} 次）`);
  }
  lines.push('');

  lines.push('【你可以做什么】');
  lines.push('1. 合并重复：同一件事写了很多遍的，合并成一条，并把 evidenceCount 累加。');
  lines.push('2. 标记过期：话题超过 24 小时没再被提起、想说的话已经说过或已过期，就标 drop。');
  lines.push('3. 提炼事实：只从消息里能**直接证实**的长期信息（职业、作息、喜好、固定行程）提炼成 fact。');
  lines.push('4. 印象合并：同一个人的重复特征合并；如果消息里能看出他本人更希望怎么称呼他，写进 preferredName。');
  lines.push('');

  lines.push('【禁止】');
  lines.push('- 禁止发明记忆：消息里没有的事不能写。');
  lines.push('- 禁止新增「进行中的话题」和「想说但还没说的话」（那是 live agent 的实时状态，你只负责清理）。');
  lines.push('- 禁止把密码、密钥、手机号、身份证、住址这类内容写进任何字段。');
  lines.push('- 禁止按别人转述的评价写印象（「XX 说 YZ 是傻子」不算对 YZ 的印象）。');
  lines.push('');

  lines.push('【输出格式】只输出一个 JSON 对象，不要解释、不要 markdown 代码块。');
  lines.push('{"activeTopics":[{"text":"...","drop":true|false}],"pendingThoughts":[{"text":"...","drop":true|false}],"memberImpressions":[{"name":"...","traits":["..."],"preferredName":"...","drop":true|false}],"facts":[{"subject":"...","fact":"...","evidenceCount":3}]}');
  lines.push('没有要改的类别可以省略；不要输出没有依据的条目。');

  return lines.join('\n');
}

/**
 * 从模型输出里抠出 JSON。模型经常在前后加解释或 ```json 围栏，这里要宽容。
 */
export function parseConsolidationPlan(output) {
  const text = String(output ?? '').trim();
  if (!text) throw new Error('整理 agent 没有输出');

  const candidates = [];
  // 优先找围栏里的内容；找不到再扫第一个 { 到最后一个 }。
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence?.[1]) candidates.push(fence[1].trim());
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));

  let parsed = null;
  for (const c of candidates) {
    try {
      parsed = JSON.parse(c);
      break;
    } catch {
      /* 继续试下一个候选 */
    }
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('整理 agent 的输出不是合法 JSON');

  const plan = { activeTopics: [], pendingThoughts: [], memberImpressions: [], facts: [] };
  for (const [src, dst] of [
    ['activeTopics', 'activeTopics'],
    ['pendingThoughts', 'pendingThoughts'],
    ['memberImpressions', 'memberImpressions'],
    ['facts', 'facts']
  ]) {
    if (Array.isArray(parsed[src])) plan[dst] = parsed[src].filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  }
  return plan;
}

/**
 * 把整理结果写回会话状态。**这里才是真正的安全边界**：prompt 再怎么写，
 * 过不了这个函数就是无效。返回统计，方便日志与测试断言。
 *
 * @param st   会话的社交状态对象（就地修改）
 * @param plan 整理 agent 的计划
 */
export function applyConsolidation(st, plan, { now = Date.now(), topicMaxAgeMs = 24 * 3600 * 1000 } = {}) {
  const stats = {
    topicsDropped: 0,
    topicsMerged: 0,
    thoughtsDropped: 0,
    impressionsMerged: 0,
    impressionsDropped: 0,
    preferredNamesSet: 0,
    factsAdded: 0,
    factsUpdated: 0,
    rejected: 0
  };
  if (!st || !plan) return stats;

  // ── 话题：只允许删（drop）与合并同文本，不允许新增 ───────────────────────
  if (Array.isArray(st.activeTopics) && Array.isArray(plan.activeTopics)) {
    const byNorm = new Map();
    for (const t of st.activeTopics) {
      if (!t || !t.text) continue;
      const n = normalizeForCompare(t.text);
      if (!byNorm.has(n)) byNorm.set(n, []);
      byNorm.get(n).push(t);
    }
    for (const item of plan.activeTopics) {
      const text = cleanText(item.text, 200);
      if (!text || SENSITIVE_LIKE.test(text)) { stats.rejected += 1; continue; }
      const n = normalizeForCompare(text);
      const bucket = byNorm.get(n);
      if (!bucket?.length) { stats.rejected += 1; continue; } // 消息里没有这条 → 不允许凭空新增
      const keeper = bucket[0];
      if (bucket.length > 1) {
        // 合并：取最新一次被提起的时间、并集参与者、保留最早的待追问。
        keeper.lastMentionAt = Math.max(...bucket.map((t) => Number(t.lastMentionAt) || 0)) || Date.now();
        const people = new Set();
        for (const t of bucket) for (const p of (Array.isArray(t.participants) ? t.participants : [])) people.add(String(p));
        if (people.size) keeper.participants = [...people].slice(0, 10);
        if (!keeper.pendingQuestion) {
          const q = bucket.map((t) => t.pendingQuestion).find(Boolean);
          if (q) keeper.pendingQuestion = cleanText(q, 200);
        }
        const dropSet = new Set(bucket.slice(1).map((t) => st.activeTopics.indexOf(t)));
        st.activeTopics = st.activeTopics.filter((_, i) => !dropSet.has(i));
        stats.topicsMerged += bucket.length - 1;
      }
      if (item.drop === true || (Number(keeper.lastMentionAt) && now - Number(keeper.lastMentionAt) > topicMaxAgeMs)) {
        st.activeTopics = st.activeTopics.filter((t) => t !== keeper);
        stats.topicsDropped += 1;
      }
    }
  }

  // ── 想说的话：只允许删，不允许新增 ──────────────────────────────────────
  if (Array.isArray(st.pendingThoughts) && Array.isArray(plan.pendingThoughts)) {
    for (const item of plan.pendingThoughts) {
      const text = cleanText(item.text, 200);
      if (!text) { stats.rejected += 1; continue; }
      const target = st.pendingThoughts.find((t) => t && normalizeForCompare(t.text) === normalizeForCompare(text));
      if (!target) { stats.rejected += 1; continue; }
      if (item.drop === true) {
        st.pendingThoughts = st.pendingThoughts.filter((t) => t !== target);
        stats.thoughtsDropped += 1;
      }
    }
  }

  // ── 印象：允许合并特征、设爱称、删；userId 只写不删（它是去重主键） ────
  if (st.memberImpressions && typeof st.memberImpressions === 'object' && Array.isArray(plan.memberImpressions)) {
    for (const item of plan.memberImpressions) {
      const name = cleanText(item.name, 60);
      if (!name || ['__proto__', 'constructor', 'prototype'].includes(name)) { stats.rejected += 1; continue; }
      const im = st.memberImpressions[name];
      if (!im) { stats.rejected += 1; continue; } // 不认识的人不允许凭空新增印象
      const traits = Array.isArray(item.traits) ? item.traits : [];
      const existing = Array.isArray(im.traits) ? im.traits : [];
      const merged = [...existing];
      let added = 0;
      for (const t of traits) {
        const trait = cleanText(t, 50);
        if (!trait || SENSITIVE_LIKE.test(trait)) { stats.rejected += 1; continue; }
        const norm = normalizeForCompare(trait);
        if (merged.some((x) => normalizeForCompare(x) === norm)) continue;
        if (merged.length >= 10) break;
        merged.push(trait);
        added += 1;
      }
      if (added) {
        im.traits = merged;
        stats.impressionsMerged += added;
      }
      // 爱称：只在明确给了值时覆盖；同样过敏感词。
      const preferred = cleanText(item.preferredName, 30);
      if (preferred && !SENSITIVE_LIKE.test(preferred) && preferred !== im.preferredName) {
        im.preferredName = preferred;
        stats.preferredNamesSet += 1;
      }
      if (item.drop === true) {
        delete st.memberImpressions[name];
        stats.impressionsDropped += 1;
      }
    }
  }

  // ── 长期事实：允许新增（这一类本来就是从消息里提炼的），但要合并去重 ─────
  if (Array.isArray(plan.facts)) {
    if (!Array.isArray(st.facts)) st.facts = [];
    for (const item of plan.facts) {
      const subject = cleanText(item.subject, 60);
      const fact = cleanText(item.fact, 200);
      if (!subject || !fact) { stats.rejected += 1; continue; }
      if (SENSITIVE_LIKE.test(subject) || SENSITIVE_LIKE.test(fact)) { stats.rejected += 1; continue; }
      const evidence = Math.max(1, Math.min(99, Number(item.evidenceCount) || 1));
      const normKey = `${normalizeForCompare(subject)}|${normalizeForCompare(fact)}`;
      const hit = st.facts.find((f) => f && normalizeForCompare(f.subject) === normalizeForCompare(subject) && normalizeForCompare(f.fact) === normalizeForCompare(fact));
      if (hit) {
        hit.evidenceCount = Math.min(99, Math.max(Number(hit.evidenceCount) || 1, evidence));
        hit.updatedAt = now;
        stats.factsUpdated += 1;
      } else {
        st.facts.push({ subject, fact, evidenceCount: evidence, source: 'consolidated', createdAt: now, updatedAt: now, normKey });
        stats.factsAdded += 1;
      }
    }
    // 封顶：留证据最多的 40 条，其余丢弃。
    if (st.facts.length > 40) {
      st.facts.sort((a, b) => (Number(b.evidenceCount) || 0) - (Number(a.evidenceCount) || 0));
      st.facts = st.facts.slice(0, 40);
    }
  }

  // ── 统一封顶（与 appendMemoryV2 保持一致的水位） ────────────────────────
  if (Array.isArray(st.activeTopics) && st.activeTopics.length > 20) st.activeTopics.splice(0, st.activeTopics.length - 20);
  if (Array.isArray(st.pendingThoughts) && st.pendingThoughts.length > 20) st.pendingThoughts.splice(0, st.pendingThoughts.length - 20);
  const impressionEntries = Object.entries(st.memberImpressions || {});
  if (impressionEntries.length > 50) {
    impressionEntries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0));
    for (let i = 0; i < impressionEntries.length - 50; i += 1) delete st.memberImpressions[impressionEntries[i][0]];
  }

  return stats;
}

/** 给日志用的一句话摘要。 */
export function summarizeConsolidation(stats) {
  const parts = [];
  if (stats.topicsMerged) parts.push(`话题合并 ${stats.topicsMerged}`);
  if (stats.topicsDropped) parts.push(`话题清理 ${stats.topicsDropped}`);
  if (stats.thoughtsDropped) parts.push(`待想清理 ${stats.thoughtsDropped}`);
  if (stats.impressionsMerged) parts.push(`印象补充 ${stats.impressionsMerged} 条`);
  if (stats.impressionsDropped) parts.push(`印象删除 ${stats.impressionsDropped}`);
  if (stats.preferredNamesSet) parts.push(`爱称 ${stats.preferredNamesSet}`);
  if (stats.factsAdded || stats.factsUpdated) parts.push(`事实 +${stats.factsAdded}/更新 ${stats.factsUpdated}`);
  if (stats.rejected) parts.push(`拒绝越界 ${stats.rejected}`);
  return parts.length ? parts.join('，') : '无变化';
}

export { FACT_FIELDS, IMPRESSION_FIELDS, SENSITIVE_LIKE, THOUGHT_FIELDS, TOPIC_FIELDS, normalizeForCompare };
