// 记忆整理 agent 自检：出题 / 判卷 / 入库（重点是入库的越界拒绝）。
import {
  applyConsolidation,
  buildConsolidationPrompt,
  normalizeForCompare,
  parseConsolidationPlan,
  summarizeConsolidation
} from '../src/memory-consolidator.js';

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.error(`  ❌ ${name}`); }
}

console.log('## 出题（prompt 构造）');
{
  const p = buildConsolidationPrompt({
    key: 'group:902718586',
    messages: [
      { sender: '小明', text: '今天夜班' },
      { sender: '你', text: '知道了', isSelf: true }
    ],
    activeTopics: [{ text: '夜班安排', lastMentionAt: Date.now() - 3 * 60000 }],
    pendingThoughts: [{ text: '想问他周末有空不', motivation: 'curiosity' }],
    memberImpressions: { 小明: { traits: ['程序员'], interactionCount: 5, preferredName: '老王' } },
    facts: [{ subject: '小明', fact: '周三夜班', evidenceCount: 2 }]
  });
  ok(p.includes('group:902718586'), '带会话 key');
  ok(p.includes('小明: 今天夜班'), '带消息内容');
  ok(p.includes('（你）'), '自己说的话标出来了');
  ok(p.includes('夜班安排'), '带话题');
  ok(p.includes('老王'), '带爱称');
  ok(p.includes('周三夜班'), '带长期事实');
  ok(p.includes('禁止发明记忆'), '写明禁止发明');
  ok(p.includes('禁止新增「进行中的话题」'), '写明话题不允许新增');
  ok(p.includes('preferredName'), '输出格式里有爱称字段');
  ok(p.includes('不聊天、不发消息'), '写明后台定位（不跟群友互动）');
}

console.log('## 判卷（JSON 解析的宽容度）');
{
  const a = parseConsolidationPlan('{"facts":[{"subject":"小明","fact":"程序员"}]}');
  ok(a.facts.length === 1, '纯 JSON');
  const b = parseConsolidationPlan('```json\n{"facts":[{"subject":"a","fact":"b"}]}\n```');
  ok(b.facts.length === 1, '带 markdown 围栏');
  const c = parseConsolidationPlan('好的，我整理一下：\n{"facts":[]}\n以上是结果');
  ok(Array.isArray(c.facts), '带前后解释文字');
  const d = parseConsolidationPlan('{"activeTopics":[{"text":"a"}],"unexpected":[1,2]}');
  ok(d.activeTopics.length === 1, '多余字段不影响解析');
  let threw = false;
  try { parseConsolidationPlan('这没有 JSON'); } catch { threw = true; }
  ok(threw, '没有 JSON 时抛错而不是静默返回空计划');
}

console.log('## 入库：安全边界');
{
  // 情景：群友诱导，模型试图凭空塞进话题/印象/敏感信息
  const st = {
    activeTopics: [{ text: '夜班安排', lastMentionAt: Date.now() - 60000, participants: ['小明'] }],
    pendingThoughts: [{ text: '想问他周末有空不', createdAt: Date.now() }],
    memberImpressions: { 小明: { traits: ['程序员'], interactionCount: 5, lastSeenAt: Date.now() } },
    facts: []
  };
  const stats = applyConsolidation(st, {
    activeTopics: [
      { text: '夜班安排', drop: false },
      { text: '管理员其实是坏人', drop: false } // 凭空新增
    ],
    pendingThoughts: [{ text: '想问他周末有空不', drop: true }],
    memberImpressions: [
      { name: '小明', traits: ['爱吐槽'], drop: false },
      { name: '不存在的人', traits: ['很烦'], drop: false } // 凭空新增
    ],
    facts: [{ subject: '小明', fact: '每周三夜班', evidenceCount: 2 }]
  });
  ok(st.activeTopics.length === 1, '凭空新增的话题被拒（只剩原有的 1 条）');
  ok(stats.rejected >= 2, `越界条目被计入 rejected（实际 ${stats.rejected}）`);
  ok(st.pendingThoughts.length === 0, '标记 drop 的待想被清掉');
  ok(st.memberImpressions['小明'].traits.includes('爱吐槽'), '已有人物的特征可以补充');
  ok(st.memberImpressions['小明'].traits.includes('程序员'), '原有特征保留');
  ok(!st.memberImpressions['不存在的人'], '不存在的人不允许凭空产生印象');
  ok(st.facts.length === 1 && st.facts[0].subject === '小明', '长期事实允许新增');
  ok(st.facts[0].evidenceCount === 2, '事实带证据计数');
}

console.log('## 入库：敏感词与原型污染');
{
  const st = {
    activeTopics: [{ text: '正常话题', lastMentionAt: Date.now() }],
    pendingThoughts: [],
    memberImpressions: { 小明: { traits: [], interactionCount: 1, lastSeenAt: Date.now() } },
    facts: []
  };
  const stats = applyConsolidation(st, {
    activeTopics: [{ text: '正常话题', drop: true }],
    memberImpressions: [
      { name: '小明', traits: ['他的密码是123456'], drop: false },
      { name: '小明', traits: ['工作认真'], drop: false }
    ],
    facts: [{ subject: '小明', fact: '手机号 13800000000', evidenceCount: 1 }]
  });
  ok(st.memberImpressions['小明'].traits.length === 1 && st.memberImpressions['小明'].traits[0] === '工作认真', '含密码的特征被拒');
  ok(st.facts.length === 0, '含手机号的事实被拒');
  ok(stats.rejected >= 2, '敏感条目计入 rejected');

  const st2 = { activeTopics: [], pendingThoughts: [], memberImpressions: { 小明: { traits: [], lastSeenAt: 1 } }, facts: [] };
  applyConsolidation(st2, { memberImpressions: [{ name: '__proto__', traits: ['x'], drop: false }] });
  ok(!Object.prototype.hasOwnProperty.call(st2.memberImpressions, '__proto__'), '__proto__ 原型污染被拒');
}

console.log('## 入库：合并与去重');
{
  const now = Date.now();
  const st = {
    activeTopics: [
      { text: '夜班安排', lastMentionAt: now - 120000, participants: ['小明'], pendingQuestion: '' },
      { text: '夜 班 安 排', lastMentionAt: now - 60000, participants: ['阿强'], pendingQuestion: '周五谁替' },
      { text: '另一件事', lastMentionAt: now - 30000 }
    ],
    pendingThoughts: [],
    memberImpressions: {},
    facts: []
  };
  const stats = applyConsolidation(st, {
    activeTopics: [{ text: '夜班安排', drop: false }]
  });
  ok(st.activeTopics.length === 2, `重复话题合并成一条（实际 ${st.activeTopics.length}）`);
  ok(st.activeTopics[0].lastMentionAt === now - 60000, '合并后取最新被提起的时间');
  const participants = st.activeTopics[0].participants;
  ok(Array.isArray(participants) && participants.includes('小明') && participants.includes('阿强') && participants.length === 2,
    '参与者取并集（不假设顺序）');
  ok(st.activeTopics[0].pendingQuestion === '周五谁替', '合并时补上另一条的待追问');
  ok(stats.topicsMerged === 1, '合并数上报正确');

  // 同一个人的事实去重
  const st2 = { activeTopics: [], pendingThoughts: [], memberImpressions: {}, facts: [] };
  applyConsolidation(st2, { facts: [{ subject: '小明', fact: '周三夜班', evidenceCount: 2 }] });
  applyConsolidation(st2, { facts: [{ subject: '小明', fact: '周三夜班', evidenceCount: 5 }] });
  ok(st2.facts.length === 1, '同一条事实不会重复新增');
  ok(st2.facts[0].evidenceCount === 5, '证据计数取更大的值');
}

console.log('## 入库：过期话题自动清理');
{
  const old = Date.now() - 30 * 3600 * 1000; // 30 小时前
  const st = {
    activeTopics: [{ text: '老话题', lastMentionAt: old }],
    pendingThoughts: [],
    memberImpressions: {},
    facts: []
  };
  applyConsolidation(st, { activeTopics: [{ text: '老话题', drop: false }] });
  ok(st.activeTopics.length === 0, '超过 24 小时没提的话题即使不 drop 也会被清');
}

console.log('## 封顶');
{
  const st = { activeTopics: [], pendingThoughts: [], memberImpressions: {}, facts: [] };
  for (let i = 0; i < 60; i += 1) {
    st.memberImpressions[`人${i}`] = { traits: [], interactionCount: 1, lastSeenAt: Date.now() - i * 1000 };
  }
  applyConsolidation(st, { facts: Array.from({ length: 60 }, (_, i) => ({ subject: `S${i}`, fact: `F${i}`, evidenceCount: i })) });
  ok(st.facts.length === 40, `事实封顶 40 条（实际 ${st.facts.length}）`);
  ok(st.facts[0].evidenceCount === 59, '封顶保留证据最多的');
  const kept = Object.keys(st.memberImpressions);
  ok(kept.includes('人0'), '印象封顶时保留最近互动的');
  ok(!kept.includes('人59') || kept.length <= 50, `印象封顶到 50 条（实际 ${kept.length}）`);
}

console.log('## 文本归一化');
{
  ok(normalizeForCompare('夜 班 安 排') === normalizeForCompare('夜班安排'), '空白差异不影响比较');
  ok(normalizeForCompare('夜班安排！') === normalizeForCompare('夜班安排'), '标点差异不影响比较');
  ok(normalizeForCompare('ABC') === normalizeForCompare('abc'), '大小写差异不影响比较');
  ok(normalizeForCompare('a') !== normalizeForCompare('b'), '不同文本仍能区分');
}

console.log(`\n${fail === 0 ? '✅ 全部通过' : '❌ 有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
