/**
 * slang-describe.mjs —— 可插拔的「黑话释义」模块（不绑定 DSH）
 *
 * 设计目标：
 *   现有黑话学习链路里，释义环节要拉起一整轮 agent 会话
 *   （ensureSlangLearnerSession + submitPrompt + waitLearnerTurn），
 *   20~30 个候选词就烧掉一整轮 token。这里改成一次性批量 chat completion：
 *   把候选词拼进一段 prompt，一次拿回所有释义。
 *
 * 三种模式：
 *   - local  ：本模块自己拼 prompt + 调 opts.callModel（普通 chat completion），解析 JSON。
 *   - dsh    ：不调模型，原样返回候选清单，由调用方走原来的 agentHost 路径（向后兼容）。
 *   - manual ：什么都不做，返回空数组（人工维护黑话表时用）。
 *
 * 本文件不含任何网络请求，也不 import 任何第三方依赖；网络能力完全由调用方注入。
 */

/** 释义结果单条形状（仅作文档说明，运行时不校验类型） @typedef {Object} SlangMeaning
 * @property {string} content   候选词原文
 * @property {string} meaning   ≤30 字释义；非本群黑话则留空
 * @property {string} usage     用法说明；非黑话留空
 * @property {string} example   例句；非黑话留空
 */

const DEFAULT_MAX_TOKENS_CAP = 4096;
const DEFAULT_MAX_TOKENS_FLOOR = 512;
const TOKENS_PER_CANDIDATE = 150;

/**
 * 把候选词拼成发给模型的 prompt。
 * 要求模型只输出 JSON 数组，字段固定，非黑话的释义字段留空。
 *
 * @param {Array<{content: string, localCount?: number}>} candidates
 * @returns {string}
 */
export function buildPrompt(candidates) {
  const lines = candidates
    .map((c, i) => {
      const n = Number.isFinite(c.localCount) ? c.localCount : 0;
      return `${i + 1}. ${c.content}（本群出现 ${n} 次）`;
    })
    .join('\n');

  return [
    '你是一个中文网络黑话词典编辑。下面是从某个 QQ 群里自动提取出来的候选词，按出现次数排序。',
    '',
    '任务：逐个判断「这个词是不是这个群特有的黑话」——即群内约定俗成、字面意思与实际含义有明显偏差、',
    '或者只有群成员才懂的缩写/梗/昵称。普通网络用语、常见缩写、正常书面词汇都算「不是」。',
    '',
    '对每个候选词输出一个对象，字段固定：',
    '  - content: 原词，一字不改地照抄',
    '  - meaning: 是黑话时给出不超过 30 字的中文释义；不是黑话时必须为空字符串 ""',
    '  - usage: 是黑话时说明使用场景与语气（如「阴阳怪气地夸人」）；不是黑话时为空字符串 ""',
    '  - example: 是黑话时给一句群聊里真实的用法例句；不是黑话时为空字符串 ""',
    '',
    '硬性要求：',
    '  1. 只输出一个 JSON 数组，不要输出任何解释、前后缀、Markdown 代码围栏或注释。',
    '  2. 数组长度必须与候选词数量一致，顺序保持一致，一个都不能漏。',
    '  3. 判断不确定时按「不是黑话」处理，meaning 留空，不要编造。',
    '',
    '候选词：',
    lines,
    '',
    '现在输出 JSON 数组：'
  ].join('\n');
}

/**
 * 从模型输出里稳妥地抠出 JSON 数组。
 *
 * 做法：扫描全文，每遇到一个 '[' 就以它为起点做「方括号配平扫描」，
 * 扫描过程中跳过字符串字面量（" ' `）与反斜杠转义，保证
 *   - 字符串里的 [ ] 不计入深度（如 example 写着 "yyds[1]"）
 *   - 对象内部的嵌套数组（如 {"tags":["a","b"]}）能正确回退深度
 *   - JSON 里的 \" 转义引号不会提前结束字符串状态
 * 配平成功后再用 JSON.parse 校验：能解析成数组就立刻返回；
 * 解析失败说明这个 '[' 只是散文里的噪声，继续找下一个起点。
 *
 * 不使用 indexOf('[') + lastIndexOf(']') —— 那种做法遇到嵌套括号、
 * 字符串内的方括号、散文里的孤立方括号都会截错。
 *
 * @param {string} text 模型原始输出
 * @returns {any[]|null} 解析出的数组；彻底找不到时返回 null
 */
export function extractJsonArray(text) {
  if (typeof text !== 'string' || text.length === 0) return null;

  const src = text;
  const candidates = [];
  // 逐个起点收集，而不是「第一个能 parse 的就返回」。
  // 实测事故：模型输出「分析如下 [1]：\n```json\n[{...}]\n```」，散文里的 [1] 是合法 JSON 数组，
  // 先到先得会把它当成结果 —— 后续按 content 对齐全部落空，整批释义变成空串。
  for (let start = 0; start < src.length; start++) {
    if (src[start] !== '[') continue;
    if (candidates.length >= 32) break;

    const slice = balancedSlice(src, start);
    if (slice === null) continue;

    const parsed = tryParseArray(slice);
    if (parsed !== null) candidates.push(parsed);
  }

  if (candidates.length === 0) return null;
  // 优先返回「至少含一个对象元素」的数组：那才是模型给的条目列表。
  for (const parsed of candidates) {
    if (parsed.some((item) => item && typeof item === 'object' && !Array.isArray(item))) return parsed;
  }
  // 全是标量数组（如 [1]、["a"]）时退回第一个，保持「确实是数组就返回」的旧语义。
  return candidates[0];
}

/**
 * 从 start 位置（必须是 '['）开始做配平扫描，返回配平成功的子串。
 * 跳过字符串字面量与转义；任何一处失配就返回 null。
 * @param {string} src
 * @param {number} start
 * @returns {string|null}
 */
function balancedSlice(src, start) {
  let depth = 0;
  let inString = false;
  let quote = '';
  let escaped = false;

  for (let i = start; i < src.length; i++) {
    const ch = src[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) {
        inString = false;
        quote = '';
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      inString = true;
      quote = ch;
      continue;
    }

    if (ch === '[') {
      depth++;
      continue;
    }

    if (ch === ']') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
      if (depth < 0) return null; // 提前闭合，说明起点不是真正的数组开始
      continue;
    }
  }

  return null; // 扫到结尾都没闭合
}

/**
 * 在配平出来的子串上尝试 JSON.parse，并要求结果是数组。
 * @param {string} slice
 * @returns {any[]|null}
 */
function tryParseArray(slice) {
  const attempts = [slice];

  // 兜底：模型偶尔会在 JSON 里用单引号或尾随逗号，做一次轻量修补再试。
  attempts.push(
    slice
      .replace(/,\s*([\]}])/g, '$1') // 去掉尾随逗号
      .replace(/[\u201c\u201d]/g, '"') // 全角双引号 -> 半角
      .replace(/[\u2018\u2019]/g, "'")
  );

  for (const candidate of attempts) {
    try {
      const value = JSON.parse(candidate);
      if (Array.isArray(value)) return value;
    } catch {
      // 继续尝试下一种修补
    }
  }
  return null;
}

/**
 * 归一化单条结果，保证四个字段都是字符串。
 * @param {any} item
 * @param {string} fallbackContent
 * @returns {SlangMeaning}
 */
function normalizeItem(item, fallbackContent) {
  const o = item && typeof item === 'object' ? item : {};
  const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
  return {
    content: str(o.content) || fallbackContent,
    meaning: str(o.meaning),
    usage: str(o.usage),
    example: str(o.example)
  };
}

/**
 * 给模型回包做长度估算：候选越多，需要的 maxTokens 越大。
 * @param {number} count
 * @param {number} [userCap]
 * @returns {number}
 */
function estimateMaxTokens(count, userCap) {
  const want = count * TOKENS_PER_CANDIDATE + DEFAULT_MAX_TOKENS_FLOOR;
  const cap = Number.isFinite(userCap) && userCap > 0 ? userCap : DEFAULT_MAX_TOKENS_CAP;
  return Math.min(cap, Math.max(DEFAULT_MAX_TOKENS_FLOOR, want));
}

/**
 * 把模型返回的数组按候选词对齐：先精确匹配 content，再按顺序回退，
 * 保证返回顺序与入参一致、每条都有 content。
 * @param {any[]} rows
 * @param {Array<{content: string}>} candidates
 * @returns {SlangMeaning[]}
 */
function alignRows(rows, candidates) {
  const used = new Set();
  const byContent = new Map();
  rows.forEach((r, idx) => {
    const key = r && typeof r === 'object' && typeof r.content === 'string' ? r.content.trim() : '';
    if (key && !byContent.has(key)) byContent.set(key, idx);
  });

  return candidates.map((c, i) => {
    const want = String(c.content).trim();
    let idx = byContent.has(want) && !used.has(byContent.get(want)) ? byContent.get(want) : -1;
    if (idx === -1) {
      // 模型可能改写了词形（大小写、去空白），做一次宽松匹配
      const loose = rows.findIndex((r, j) => {
        if (used.has(j) || !r || typeof r !== 'object') return false;
        return String(r.content ?? '').replace(/\s+/g, '').toLowerCase() === want.replace(/\s+/g, '').toLowerCase();
      });
      idx = loose;
    }
    if (idx === -1) {
      // 精确匹配与宽松匹配都没命中时，**不再按位置回退**。
      // 实测事故：「分析如下 [1]」里散文的 [1] 被当结果，或模型改写了词形，
      // 按位置回退会把「别的词的释义」安到这个词头上——比释义为空更糟。
      return { content: want, meaning: '', usage: '', example: '' };
    }

    used.add(idx);
    return normalizeItem(rows[idx], want);
  });
}

/**
 * 候选词的「需要走原 agent 路径」清单字符串（mode=dsh 时返回给调用方）。
 * @param {Array<{content: string, localCount?: number}>} candidates
 * @returns {string}
 */
function buildNeedList(candidates) {
  return candidates
    .map((c, i) => `${i + 1}. ${c.content}${Number.isFinite(c.localCount) ? `（本群出现 ${c.localCount} 次）` : ''}`)
    .join('\n');
}

/**
 * 批量释义主入口。
 *
 * @param {Array<{content: string, localCount?: number}>} candidates 候选词，20~30 条为佳
 * @param {Object} [opts]
 * @param {"local"|"dsh"|"manual"} [opts.mode="local"] 释义模式
 * @param {(prompt: string, params: {maxTokens: number, temperature: number}) => (string|Promise<string|{text?: string, content?: string}>)} [opts.callModel]
 *        普通 chat completion 适配器；mode=local 时必填。返回字符串或 {text}/{content} 均可。
 * @param {(msg: string, extra?: any) => void} [opts.log] 日志回调，默认不输出
 * @param {number} [opts.maxTokens] 覆盖 maxTokens 上限
 * @param {number} [opts.temperature=0.2] 采样温度
 * @returns {Promise<SlangMeaning[] | {mode: "dsh", need: string}>}
 *          local/manual 返回数组；dsh 返回 {mode:"dsh", need}
 */
export async function describeCandidates(candidates, opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const mode = opts.mode || 'local';

  if (!Array.isArray(candidates)) {
    throw new TypeError('describeCandidates: candidates 必须是数组');
  }

  // 过滤掉空词与重复词，保留原始顺序（顺序决定 prompt 里的编号与回填位置）
  const seen = new Set();
  const list = [];
  for (const c of candidates) {
    if (!c || typeof c.content !== 'string') continue;
    const content = c.content.trim();
    if (!content || seen.has(content)) continue;
    seen.add(content);
    list.push({
      content,
      localCount: Number.isFinite(c.localCount) ? c.localCount : 0
    });
  }

  if (mode === 'manual') {
    log('[slang-describe] mode=manual，跳过释义');
    return [];
  }

  if (mode === 'dsh') {
    const need = buildNeedList(list);
    log(`[slang-describe] mode=dsh，交回 agentHost，候选 ${list.length} 条`);
    return { mode: 'dsh', need };
  }

  if (mode !== 'local') {
    throw new RangeError(`describeCandidates: 未知 mode "${mode}"（支持 local / dsh / manual）`);
  }

  if (typeof opts.callModel !== 'function') {
    throw new TypeError('describeCandidates: mode=local 需要 opts.callModel(prompt, {maxTokens, temperature})');
  }

  if (list.length === 0) return [];

  const prompt = buildPrompt(list);
  const params = {
    maxTokens: estimateMaxTokens(list.length, opts.maxTokens),
    temperature: Number.isFinite(opts.temperature) ? opts.temperature : 0.2
  };

  log(`[slang-describe] mode=local，候选 ${list.length} 条，prompt ${prompt.length} 字，maxTokens=${params.maxTokens}`);

  const raw = await opts.callModel(prompt, params);

  // 兼容：适配器可能返回字符串，也可能返回 {text} / {content}
  const text =
    typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object'
        ? String(raw.text ?? raw.content ?? '')
        : '';

  const rows = extractJsonArray(text);
  if (!rows) {
    log(`[slang-describe] 模型输出解析失败，原文 ${text.length} 字，返回空释义`);
    return list.map((c) => ({ content: c.content, meaning: '', usage: '', example: '' }));
  }

  const aligned = alignRows(rows, list);
  const hit = aligned.filter((r) => r.meaning).length;
  log(`[slang-describe] 解析成功：返回 ${aligned.length} 条，其中黑话 ${hit} 条`);
  return aligned;
}

/* ------------------------------------------------------------------ *
 *  自测块：不接外网，用假 callModel 喂一段带噪声的输出。
 *  只有直接执行本文件时才跑（import 时不产生副作用）。
 * ------------------------------------------------------------------ */

/** 构造一段刻意难看的模型输出：散文 + 未闭合方括号 + 代码围栏 + 嵌套数组 + 字符串内方括号 + 转义引号 */
function makeNoisyModelOutput() {
  return [
    '好的，我先说明一下判断口径（这段是废话，里面还塞了个不闭合的方括号 [ 来干扰解析）。',
    '注意：第三条是黑话，第二条不是。',
    '```json',
    '[',
    '  {',
    '    "content": "yyds",',
    '    "meaning": "永远的神，夸人水平极高",',
    '    "usage": "夸赞时用，略带夸张",',
    '    "example": "这波操作 yyds[1]，我服了"',
    '  },',
    '  {',
    '    "content": "dddd",',
    '    "meaning": "",',
    '    "usage": "",',
    '    "example": ""',
    '  },',
    '  {',
    '    "content": "渗透杯",',
    '    "meaning": "群内自嘲式称呼，指一起做安全测试的活动",',
    '    "usage": "半开玩笑地说约练",',
    '    "example": "今晚开个渗透杯？[群公告]",',
    '    "tags": ["黑话", "群内梗"],',
    '    "nested": {"brackets": ["a[0]", "b[1]"], "note": "他说 \\"别怕\\" 然后跑了"}',
    '  }',
    ']',
    '```',
    '以上共 3 条。还有一个孤立的右括号 ] 和左括号 [ 留在正文里，不要被它们骗到。'
  ].join('\n');
}

/** 期望值：从上面那段噪声里应该抠出来的东西 */
const NOISY_EXPECT = [
  {
    content: 'yyds',
    meaning: '永远的神，夸人水平极高',
    example: '这波操作 yyds[1]，我服了'
  },
  {
    content: 'dddd',
    meaning: '',
    example: ''
  },
  {
    content: '渗透杯',
    meaning: '群内自嘲式称呼，指一起做安全测试的活动',
    example: '今晚开个渗透杯？[群公告]'
  }
];

/**
 * 跑全部自测，返回 {ok, checks:[{name, pass, detail}]}。不抛异常。
 * @returns {{ok: boolean, checks: Array<{name: string, pass: boolean, detail: string}>}}
 */
export function runSelfTest() {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: String(detail) });

  const noisy = makeNoisyModelOutput();

  // 1) extractJsonArray：基本抠取
  const parsed = extractJsonArray(noisy);
  add('extractJsonArray 返回数组', Array.isArray(parsed), `类型=${typeof parsed}，长度=${Array.isArray(parsed) ? parsed.length : 'n/a'}`);
  if (!Array.isArray(parsed)) return { ok: false, checks };

  add('数组长度=3（未把散文概率当成元素）', parsed.length === 3, `实际长度=${parsed.length}`);

  // 2) 嵌套数组与嵌套对象完整保留
  const third = parsed[2] || {};
  add(
    '嵌套数组完整保留',
    Array.isArray(third.tags) && third.tags.length === 2 && third.tags[0] === '黑话',
    `tags=${JSON.stringify(third.tags)}`
  );
  add(
    '嵌套对象内字符串含方括号未破坏配平',
    third.nested && third.nested.brackets && third.nested.brackets[1] === 'b[1]',
    `nested.brackets=${JSON.stringify(third.nested && third.nested.brackets)}`
  );

  // 3) 转义引号：\'他说 "别怕" 然后跑了\' 必须原样存活
  const wantNote = '他说 "别怕" 然后跑了';
  add(
    '转义引号还原正确',
    third.nested && third.nested.note === wantNote,
    `note=${JSON.stringify(third.nested && third.nested.note)}`
  );

  // 4) 字符串里的方括号没有被切片污染
  add(
    '字符串内方括号保留',
    parsed[0] && parsed[0].example === NOISY_EXPECT[0].example,
    `example=${JSON.stringify(parsed[0] && parsed[0].example)}`
  );

  // 5) 前置未闭合方括号 + 后置孤立括号没有导致截错（content/meaning 逐项比对）
  const mismatch = NOISY_EXPECT.filter((e, i) => {
    const got = parsed[i] || {};
    return got.content !== e.content || got.meaning !== e.meaning || got.example !== e.example;
  });
  add('三项期望值逐条吻合', mismatch.length === 0, `不吻合 ${mismatch.length} 项`);

  // 6) 退化输入不崩
  add('null 输入返回 null', extractJsonArray(null) === null, 'null -> null');
  add('无数组文本返回 null', extractJsonArray('完全没有 JSON 数组的一段话') === null, '无数组 -> null');
  add(
    '空数组能被抠出',
    JSON.stringify(extractJsonArray('前言 [] 后记')) === '[]',
    `结果=${JSON.stringify(extractJsonArray('前言 [] 后记'))}`
  );

  // 7) 端到端：假 callModel 返回噪声，mode=local 应拿到对齐后的释义
  let receivedPrompt = '';
  let receivedParams = null;
  const fakeCallModel = (prompt, params) => {
    receivedPrompt = prompt;
    receivedParams = params;
    return { text: noisy };
  };

  const candidates = [
    { content: 'yyds', localCount: 12 },
    { content: 'dddd', localCount: 8 },
    { content: '渗透杯', localCount: 5 },
    { content: '开会', localCount: 9 } // 模型没给它结果，应回填空释义但保留 content
  ];

  return (async () => {
    try {
      const out = await describeCandidates(candidates, { mode: 'local', callModel: fakeCallModel });
      add('mode=local 返回数组', Array.isArray(out), `类型=${typeof out}`);
      add('返回条数=入参条数(4)', Array.isArray(out) && out.length === 4, `实际=${out.length}`);
      add(
        '按 content 对齐（顺序与入参一致）',
        out.every((r, i) => r.content === candidates[i].content),
        out.map((r) => r.content).join(',')
      );
      add(
        '漏答候选回填空释义',
        out[3] && out[3].meaning === '' && out[3].content === '开会',
        `第4条=${JSON.stringify(out[3])}`
      );
      add('黑话命中 1 条(yyds)，非黑话 dddd 释义为空',
        out[0].meaning.length > 0 && out[1].meaning === '',
        `yyds="${out[0].meaning}" dddd="${out[1].meaning}"`
      );
      add('prompt 含候选词与 JSON 约束', receivedPrompt.includes('yyds') && receivedPrompt.includes('JSON 数组'), `prompt ${receivedPrompt.length} 字`);
      add('callModel 收到 maxTokens/temperature',
        !!receivedParams && receivedParams.maxTokens > 0 && Number.isFinite(receivedParams.temperature),
        JSON.stringify(receivedParams)
      );

      // 8) 其它模式
      const dshOut = await describeCandidates(candidates, { mode: 'dsh' });
      add('mode=dsh 返回 {mode:"dsh", need}', dshOut.mode === 'dsh' && dshOut.need.includes('yyds'), `need 行数=${dshOut.need.split('\n').length}`);

      const manualOut = await describeCandidates(candidates, { mode: 'manual' });
      add('mode=manual 返回空数组', Array.isArray(manualOut) && manualOut.length === 0, `长度=${manualOut.length}`);

      // 9) 去重与非法项
      const dedup = await describeCandidates(
        [{ content: ' yyds ' }, { content: 'yyds' }, { content: '' }, null, { content: '渗透杯', localCount: 3 }],
        { mode: 'local', callModel: fakeCallModel }
      );
      add('去重/过滤空词', dedup.length === 2 && dedup[0].content === 'yyds', dedup.map((r) => r.content).join(','));

      return { ok: checks.every((c) => c.pass), checks };
    } catch (err) {
      add('端到端自测未抛异常', false, `${err && err.message ? err.message : err}`);
      return { ok: false, checks };
    }
  })();
}

/** 判断当前是否为直接执行（而不是被 import） */
function isMainModule() {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').toLowerCase()
      === String(entry).replace(/\\/g, '/').toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runSelfTest().then((res) => {
    // 输出纪律：只打结论 + 失败项，最多几行
    const failed = res.checks.filter((c) => !c.pass);
    console.log(`[self-test] ${res.ok ? 'PASS' : 'FAIL'}  用例 ${res.checks.length} 项，失败 ${failed.length} 项`);
    for (const f of failed) console.log(`  FAIL ${f.name} -> ${f.detail}`);
    if (res.ok) console.log('[self-test] extractJsonArray 与 describeCandidates 全部通过');
    process.exitCode = res.ok ? 0 : 1;
  });
}
