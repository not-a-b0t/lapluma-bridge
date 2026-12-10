/**
 * slang-candidates.mjs —— 纯本地黑话候选发现模块（草案）
 *
 * 设计意图（为什么不用模型）
 * ------------------------------------------------------------------
 * 现有 C:/qq-bridge/src/slang-learner.js 走 DSH 满血层跑 agent，prompt 里写的是
 * 「优先提取：拼音缩写、网络流行语」。这个提法本身就是错的：它奖励的是「全民
 * 都能用的词」，而我们要的是「只有这个群才这么说的词」。模型被问「这有什么黑话」
 * 时只会复读互联网常识，于是库里 2000 条全是 66 / zdjd / 可爱捏。
 *
 * 本模块完全不调模型、不联网、不读配置，只做本地 n-gram 统计，回答一个问题：
 * 「在这个群的这份消息窗口里，哪些 2~6 字片段反复出现、且不像普通话常用词？」
 * 它只产出「候选」，判断留给跨群对比与人审。
 *
 * 三层职责
 *   1) discoverCandidates  单群内的候选发现（纯频率 + 结构过滤）
 *   2) crossGroupFrequency 候选在多少个群里高频出现（判断「群内通用 vs 全网通用」）
 *   3) buildKnownWordSet   把跨群高频词并入已知词表，给下一轮 discovery 减噪
 *   4) passSlangGate       入库闸门（长度/释义/注入字符/虚词），最后一道防线
 *
 * 关键取舍
 *   - 用「每条消息内去重」而非原始出现次数：刷屏「哈哈哈哈哈哈哈」不应该把一个词
 *     顶到第一，黑话的价值在「多少条消息里有人在用」。
 *   - 先统计、后过滤：只有先拿到所有片段的全量计数，才能判断某个短片段是不是
 *     被一个更长的候选「完全覆盖」（例如 yyds 里的碎片、哈哈哈里的哈）。
 *   - ASCII 只收整 token、不滑窗：拼音缩写是整块出现的，滑窗只会产出一堆噪声。
 *   - 白名单用「子串展开」预构建：晚上好 → 晚上/上好…，这样 2 字碎片不会从
 *     长白名单词里漏出来。
 *
 * 无外部依赖，Node 18+ ESM。
 */

/* ==========================================================================
 * 0. 常量与基础工具
 * ========================================================================== */

/** 连续中文片段：基本区 + 扩展 A + 兼容区。扩展 B 需要代理对，n-gram 场景价值低，不处理。 */
const CJK_RUN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;
/** 英数 token：整块提取，后续不滑窗。 */
const ASCII_RUN_RE = /[A-Za-z0-9]+/g;
/** 纯 ASCII 数字（NFKC 之后全角数字已转半角）。 */
const PURE_NUMBER_RE = /^[0-9]+$/;

/**
 * 中文虚词/功能字单字表。只用于 passSlangGate 的「整词皆为虚词」判定，
 * 不含实义动词，避免把「打卡」「上车」这类真黑话拦掉。
 */
const PARTICLE_CHARS = new Set(
  Array.from('的了着过是在有和与就才也都很太更最不没别把被让给对从向到为以及或但而则却若这那哪谁么吧吗呢啊呀哦嗯哈嘿呵嘻个且并况乃均')
);

/**
 * 常见虚词 / 指代 / 连接 / 时间副词整词表。
 * 注意：这张表是「闸门」用的，宜窄不宜宽；「知道」「感觉」这类实义高频词
 * 交给 crossGroupFrequency 的跨群统计去淘汰，不要在这里一刀切。
 */
export const FUNCTION_WORDS = new Set([
  '我们', '你们', '他们', '她们', '它们', '咱们', '大家', '自己', '别人', '各位',
  '这个', '那个', '这些', '那些', '这样', '那样', '这里', '那里', '哪里', '哪个',
  '什么', '怎么', '为何', '为什么', '如何', '是否', '多少', '几个',
  '因为', '所以', '但是', '然后', '如果', '虽然', '而且', '不过', '就是', '还是',
  '已经', '现在', '今天', '明天', '昨天', '刚才', '后来', '以后', '以前', '时候',
  '可以', '应该', '可能', '也许', '大概', '其实', '反正', '确实', '真的', '一下',
  '一样', '一直', '一起', '一定', '有点', '有些', '比较', '非常', '特别', '稍微',
]);

/**
 * 普通话常用词表（2026-12-09 新增，专为闸门加固）。
 *
 * 为什么必须有这一层：实测把线上 887 条群消息（清洗后 570 条）喂给 discoverCandidates，
 * 60 个原始候选里 37 个过得了旧闸门 —— 而其中 16 个是「出来」「世界」「感觉」「好了」
 * 「睡觉」「一个」「有人」「大哥」「今日」「内存」「的话」「不起」「身体」「小助手」
 * 「怎么没」这类普通话常用词。旧闸门只拦虚词（FUNCTION_WORDS）和纯虚词拼接，
 * 对「常用名词/常用形容词」毫无辨识力，开了 enabled 就是往库里灌普通词。
 *
 * 词表是按「线上实测被误放行的词」+ 同类扩展人工整理的，不是自动生成的。
 * 覆盖实测 16/16，误伤实测黑话 0/4（矿石病了 / 小羊 / 远行商人 / 睡觉小助手）。
 *
 * 判定是整词相等，不是子串：所以「睡觉小助手」不会被「睡觉」误挡。
 */
export const COMMON_WORDS = new Set([
  // 时间
  '时间',
  '早上', '晚上', '中午', '下午', '今日', '昨日', '每天', '天天', '这会儿',
  // 数量与指代
  '一个', '一般', '一些', '一点',
  '朋友', '大哥', '老哥', '兄弟', '姐妹',
  '有人', '没人', '个人', '东西', '事情', '问题', '地方', '情况', '结果',
  // 动作与状态
  '出来', '出去', '进来', '进去', '过来', '过去', '回来', '回去', '起来', '下去',
  '感觉', '觉得', '认为', '知道', '明白', '理解', '看到', '听到', '想到', '做到',
  '好了', '行了', '不能', '不会', '不用', '不要', '没事', '没什么',
  '睡觉', '起床', '吃饭', '喝水', '上班', '下班', '回家', '出门', '工作', '学习',
  '身体', '心情', '精神', '力气', '状态', '样子', '意思', '想法', '做法', '看法',
  // 连接与否定
  '的话',
  '不起', '不到', '不行', '不好', '不对', '不少', '不够', '不了', '不去', '不来',
  '不知', '不懂', '不敢', '不算', '不管', '不是',
  // 常见名词
  '世界', '社会', '生活', '人生', '天下', '地球', '国家', '城市', '农村', '家庭',
  '内存', '硬盘', '显卡', '屏幕', '手机', '电脑', '系统', '软件', '程序', '代码',
  // 工具与媒体
  '小助手', '机器人', '管理员', '群主', '文件', '消息', '图片', '视频', '音乐',
  // 疑问组合（由虚词拼出来但仍是普通问法）
  '怎么没', '怎么样', '怎么办', '是什么', '有什么', '干什么',
]);

/**
 * 黑话白名单：全民都在用、或者在群里纯属语气/寒暄的词。
 * 这些词永远不该进候选库。注意写入时用小写/常规写法，匹配时会做归一。
 */
export const SLANG_WHITELIST = new Set([
  // 笑声与语气
  '哈哈', '哈哈哈', '哈哈哈哈', '呵呵', '嘿嘿', '嘻嘻', '嘎嘎', '啊啊', '哎呀', '哎哟',
  '笑死', '笑哭', '哈哈笑', '呵呵呵', '嗯嗯', '哦哦', '啊啊啊', '嘤嘤', '呜呜',
  // 寒暄
  '晚上好', '早上好', '下午好', '中午好', '晚安', '早安', '午安',
  '在吗', '在么', '在不在', '在嘛', '你好', '您好', '大家好', '幸会',
  // 客套
  '谢谢', '谢谢你', '多谢', '感谢', '辛苦了', '辛苦', '收到', '知道了', '明白了',
  '好的', '好滴', '好嘞', '好吧', '行吧', '可以', '没问题', '没事', '没关系',
  '不客气', '客气', '随便', '都行', '算了', '加油', '厉害了', '厉害', '牛逼', '牛啊',
  // 网络全民用语（现有库里被误收的那一类，直接拉黑）
  '绝了', '这波', '好家伙', 'emmm', 'emm', 'hhh', 'hahaha', 'lol', 'ok', 'okay',
  'yyds', 'zdjd', 'xswl', 'awsl', 'nsdd', 'u1s1', 'zqsg', 'dddd', 'plmm',
]);

/* ==========================================================================
 * 1. 归一化与文本切分
 * ========================================================================== */

/** 候选归一：全角转半角、去首尾空白、ASCII 小写。中文不受影响。 */
export function normalizeCandidate(word) {
  return String(word ?? '').normalize('NFKC').trim().toLowerCase();
}

/** 按码点计长度（中文一字=1，emoji 序列按码点，不做字素簇合并）。 */
function codePointLength(str) {
  let n = 0;
  for (const _ of str) n += 1;
  return n;
}

/** QQ 桥接消息里常见脏东西：CQ 码、URL、@昵称。都会污染 n-gram，先剥掉。 */
function prepareText(raw, opts) {
  if (raw == null) return '';
  let s = String(raw);
  if (s === '') return '';
  if (opts.normalize !== false) s = s.normalize('NFKC');
  if (opts.stripCQ !== false) s = s.replace(/\[CQ:[^\]]*\]/g, ' ');
  if (opts.stripUrls !== false) {
    s = s.replace(/(?:https?:\/\/|www\.)[^\s，。！？、；：""''（）【】[\]{}<>]+/gi, ' ');
  }
  if (opts.stripAt !== false) s = s.replace(/@[^\s@，。！？、；：""''（）【】]+/g, ' ');
  return s;
}

/**
 * 遍历一条文本里的所有候选片段。
 * - 中文：在连续片段内做 2..maxLen 的定长滑窗
 * - 英数：整 token，长度 2..maxAsciiLen，纯数字跳过（66 不是黑话，是节奏）
 */
function eachNgram(text, opts, visit) {
  const cjkRuns = text.match(CJK_RUN_RE);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      const chars = Array.from(run);
      const runLen = chars.length;
      if (runLen < opts.minLen) continue;
      const maxN = Math.min(opts.maxLen, runLen);
      for (let n = opts.minLen; n <= maxN; n += 1) {
        for (let i = 0; i + n <= runLen; i += 1) {
          visit(chars.slice(i, i + n).join(''), n);
        }
      }
    }
  }
  if (opts.ascii === false) return;
  const asciiRuns = text.match(ASCII_RUN_RE);
  if (asciiRuns) {
    for (const run of asciiRuns) {
      const token = run.toLowerCase();
      if (token.length < opts.minLen) continue;
      if (token.length > opts.maxAsciiLen) continue; // 超长多半是编码残片
      if (PURE_NUMBER_RE.test(token)) continue;
      visit(token, token.length);
    }
  }
}

/**
 * 一个候选是不是「纯符号 / 刷屏重复」。
 * 重复阈值取 ≥3：2 字叠词（谢谢、爸爸妈妈）是正常词，3 个以上同字才是刷屏。
 */
function isDegenerate(word) {
  const chars = Array.from(word);
  if (chars.length >= 3 && chars.every((c) => c === chars[0])) return true;
  // 去掉所有字母类字符后为空 → 纯标点/emoji
  if (word.replace(/[^\p{L}]/gu, '').length === 0) return true;
  return false;
}

/* ==========================================================================
 * 2. 白名单预构建
 * ========================================================================== */

/**
 * 把白名单词展开成「所有 2..6 字子串」的集合。
 * 这样「晚上好」会把「晚上」「上好」一并屏蔽，避免长词被拦、碎片漏网。
 */
function buildWhitelistBlockSet(whitelist) {
  const blocked = new Set();
  if (!whitelist) return blocked;
  const source = Array.isArray(whitelist) ? whitelist : Array.from(whitelist);
  for (const raw of source) {
    const word = normalizeCandidate(raw);
    if (!word) continue;
    blocked.add(word);
    const chars = Array.from(word);
    for (let n = 2; n <= 6; n += 1) {
      for (let i = 0; i + n <= chars.length; i += 1) {
        blocked.add(chars.slice(i, i + n).join(''));
      }
    }
  }
  return blocked;
}

/* ==========================================================================
 * 3. 选项解析
 * ========================================================================== */

const BASE_DEFAULTS = Object.freeze({
  topK: 50,            // 返回条数上限
  minCount: 3,         // 低频阈值：至少出现在 3 条消息里（消息级去重后）
  minSenders: 1,       // 至少被几个不同发送者用过；默认 1，群小时可放开
  minLen: 2,           // 最短候选
  maxLen: 6,           // 最长候选（中文）
  maxAsciiLen: 10,     // 英数 token 长度上限
  dedupePerMessage: true, // 同一条消息里重复只算一次（防刷屏）
  maxMessages: 2000,   // 只取最近 N 条，控制内存
  sinceMs: null,       // 若给毫秒时间戳，只统计 time >= sinceMs 的消息
  ascii: true,         // 是否统计英数 token
  normalize: true,     // NFKC 归一
  stripCQ: true,       // 剥 [CQ:...]
  stripUrls: true,     // 剥 URL
  stripAt: true,       // 剥 @昵称
  whitelist: undefined,// undefined → SLANG_WHITELIST；false/null → 关闭
  known: null,         // 已知词（Set/Map/数组），命中即跳过
});

/** 归一化 opts，并预构建白名单与 known 集合（避免在热循环里反复构造）。 */
function resolveOpts(opts) {
  const o = { ...BASE_DEFAULTS, ...(opts || {}) };
  o.minCount = Math.max(1, Number(o.minCount) || 1);
  o.topK = Math.max(0, Number(o.topK) || 0);
  o.minLen = Math.max(1, Number(o.minLen) || 1);
  o.maxLen = Math.max(o.minLen, Number(o.maxLen) || o.minLen);
  o.whitelistSet = o.whitelist === false || o.whitelist === null
    ? null
    : buildWhitelistBlockSet(o.whitelist === undefined ? SLANG_WHITELIST : o.whitelist);
  o.knownSet = toSet(o.known);
  return o;
}

/** 把各种形态的「词集合」归一成 Set<string>；null 时返回空 Set。 */
function toSet(input) {
  const out = new Set();
  if (!input) return out;
  if (input instanceof Set) {
    for (const v of input) if (v != null) out.add(normalizeCandidate(v));
    return out;
  }
  if (Array.isArray(input)) {
    for (const v of input) {
      const word = typeof v === 'string' ? v : (v && (v.content ?? v.word ?? v.text));
      if (word != null) out.add(normalizeCandidate(word));
    }
    return out;
  }
  if (typeof input === 'object') {
    // Map 或普通对象；只认「键是词」的形态，值当作元数据忽略
    const entries = input instanceof Map || typeof input.entries === 'function'
      ? input.entries()
      : Object.entries(input);
    for (const [k] of entries) out.add(normalizeCandidate(k));
  }
  return out;
}

/** 遍历 Map / 普通对象 / [{key,value}] / [[k,v]] 形态的字典。 */
function* dictEntries(input) {
  if (!input) return;
  if (input instanceof Map) {
    yield* input.entries();
    return;
  }
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item) continue;
      if (Array.isArray(item) && item.length >= 2) yield [item[0], item[1]];
      else if (typeof item === 'object') {
        const key = item.key ?? item.groupKey ?? item.id ?? item.name;
        if (key !== undefined) yield [key, item.value ?? item.stats ?? item];
      }
    }
    return;
  }
  if (typeof input === 'object') {
    yield* Object.entries(input);
  }
}

/** 从消息对象里取正文：兼容 plain / text / content / message / msg。 */
function messageText(m) {
  if (m == null) return '';
  if (typeof m === 'string') return m;
  return m.plain ?? m.text ?? m.content ?? m.message ?? m.msg ?? '';
}

/** 从消息对象里取发送者；缺省给空串，保证 senders.size 至少为 1。 */
function messageSender(m) {
  if (m == null || typeof m === 'string') return '';
  const s = m.sender ?? m.userId ?? m.uin ?? m.from ?? m.qq ?? '';
  return String(s ?? '');
}

/** 取消息时间戳（毫秒）；无法解析返回 null。 */
function messageTime(m) {
  if (m == null || typeof m === 'string') return null;
  const t = m.time ?? m.timestamp ?? m.ts;
  if (t == null) return null;
  if (typeof t === 'number') return Number.isFinite(t) ? t : null;
  if (t instanceof Date) return Number.isNaN(t.getTime()) ? null : t.getTime();
  const parsed = Date.parse(String(t));
  return Number.isNaN(parsed) ? null : parsed;
}

/** 按 maxMessages 截尾、按 sinceMs 过滤，得到用于统计的消息列表。 */
function takeMessages(messages, opts) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  let list = messages;
  if (opts.sinceMs != null) {
    const since = Number(opts.sinceMs);
    if (Number.isFinite(since)) {
      list = list.filter((m) => {
        const t = messageTime(m);
        return t == null || t >= since; // 无时间的消息保留，避免误杀
      });
    }
  }
  if (opts.maxMessages > 0 && list.length > opts.maxMessages) {
    list = list.slice(list.length - opts.maxMessages);
  }
  return list;
}

/* ==========================================================================
 * 4. discoverCandidates —— 单群候选发现
 * ========================================================================== */

/**
 * 从消息窗口里发现「可能是本群黑话」的候选。
 *
 * @param {Array<{sender?:string, plain?:string, text?:string, time?:number|string}>} messages
 * @param {object} [opts] 见 BASE_DEFAULTS
 * @returns {Array<{content:string, localCount:number}>} 按频次降序，最多 topK 条
 *
 * 过滤顺序（顺序本身是有讲究的）：
 *   频率下限 → 发送者下限 → 纯数字 → 白名单 → 已知词
 *   → 被更长候选完全覆盖的子串（用全量计数判断）
 *   → 频次排序 → topK
 */
export function discoverCandidates(messages, opts = {}) {
  const o = resolveOpts(opts);
  const list = takeMessages(messages, o);
  const stats = new Map(); // word -> { count, senders:Set }
  const seenPerMessage = new Set();

  for (const m of list) {
    const text = prepareText(messageText(m), o);
    if (!text) continue;
    const sender = messageSender(m);
    seenPerMessage.clear();
    eachNgram(text, o, (word) => {
      if (o.dedupePerMessage && seenPerMessage.has(word)) return;
      seenPerMessage.add(word);
      let rec = stats.get(word);
      if (!rec) {
        rec = { count: 0, senders: new Set() };
        stats.set(word, rec);
      }
      rec.count += 1;
      if (sender) rec.senders.add(sender);
    });
  }

  // ---- 基础过滤 ----
  const pool = [];
  for (const [word, rec] of stats) {
    if (rec.count < o.minCount) continue;
    if (rec.senders.size < o.minSenders) continue;
    if (PURE_NUMBER_RE.test(word)) continue;
    if (o.whitelistSet && o.whitelistSet.has(word)) continue;
    if (o.knownSet.size > 0 && o.knownSet.has(word)) continue;
    if (isDegenerate(word)) continue;
    // 编码残片/ID 碎片：字母与数字混杂的短串（3a2、7b、img1、a12b）。
    // 线上实测：转发消息里的 id 与 base64 片段会被切出来当候选，
    // 释义模型对它们只能编造含义，写进库就是永久噪声。
    if (/^[a-z0-9]+$/.test(word) && /\d/.test(word) && /[a-z]/.test(word) && word.length <= 4) continue;
    // 纯 ASCII 且长度 ≤3 的碎片（img、id、abc）也不收：中文群里的 3 字母串几乎都是标签残留，
    // 真有意义的（ok / emm / lol / hhh）都在白名单里，已经在上面被拦掉了。
    if (/^[a-z]+$/.test(word) && word.length <= 3) continue;
    pool.push({
      content: word,
      localCount: rec.count,
      length: codePointLength(word),
    });
  }

  // ---- 覆盖剔除：若存在更长候选 B 包含 A，且 count(B) >= count(A)，则 A 是碎片 ----
  // 按长度分桶 + 桶内按计数降序，命中「计数已低于 A」即可 break，避免全量比较。
  // 已知取舍：minCount=1 时会过度剔除短词（长串只出现一次也会吃掉同频短词）；
  // 生产路径 minCount>=3，长串要真的反复出现才会顶掉短词，正是想要的行为。
  const buckets = [];
  for (let i = 0; i <= o.maxLen + 1; i += 1) buckets.push([]);
  for (const item of pool) {
    const idx = Math.min(item.length, o.maxLen + 1);
    buckets[idx].push(item);
  }
  for (const b of buckets) b.sort((x, y) => y.localCount - x.localCount);

  const kept = [];
  for (const item of pool) {
    let covered = false;
    for (let n = item.length + 1; n <= o.maxLen && !covered; n += 1) {
      for (const bigger of buckets[n]) {
        if (bigger.localCount < item.localCount) break; // 已按降序排列
        if (bigger.content.includes(item.content)) {
          covered = true;
          break;
        }
      }
    }
    if (!covered) kept.push(item);
  }

  // ---- 排序 + 截断 ----
  kept.sort((a, b) => {
    if (b.localCount !== a.localCount) return b.localCount - a.localCount;
    if (b.length !== a.length) return b.length - a.length;
    return a.content.localeCompare(b.content);
  });

  const limit = o.topK > 0 ? o.topK : kept.length;
  // 对外只暴露约定的两个字段，避免调用方依赖内部调试字段
  return kept.slice(0, limit).map((item) => ({
    content: item.content,
    localCount: item.localCount,
  }));
}

/* ==========================================================================
 * 5. crossGroupFrequency —— 跨群频次统计
 * ========================================================================== */

/**
 * 统计每个候选在多少个群里「高频出现」，用于区分群内黑话与全网通用词。
 *
 * @param {Map<string,{recentMessages:Array}>|object} conversations
 *        键形如 'group:123'，值是 { recentMessages }（也接受直接给消息数组）
 * @param {object} [opts] 额外支持 groupMinCount（群内至少几条消息，默认 2）
 *                       topKPerGroup（每群最多取多少候选，默认 500）
 * @returns {Map<string, Set<string>>} word -> 出现过的 groupKey 集合
 */
export function crossGroupFrequency(conversations, opts = {}) {
  const groupMinCount = Math.max(1, Number(opts.groupMinCount ?? 2));
  const topKPerGroup = Math.max(1, Number(opts.topKPerGroup ?? 500));
  // 跨群统计不传 known：我们要统计的正是「全网词」本身
  // 也默认关掉白名单：白名单词在候选阶段就出不来，但跨群计数需要保留这类信号，
  // 让 buildKnownWordSet 能把「谢谢」「晚上好」这类寒暄词也纳入 known。
  const statOpts = {
    ...opts,
    minCount: groupMinCount,
    topK: topKPerGroup,
    known: null,
    whitelist: opts.whitelist ?? false,
  };
  const result = new Map();
  for (const [groupKey, conv] of dictEntries(conversations)) {
    if (conv == null) continue;
    const msgs = Array.isArray(conv) ? conv : (conv.recentMessages ?? conv.messages ?? []);
    if (!Array.isArray(msgs) || msgs.length === 0) continue;
    const key = String(groupKey);
    for (const item of discoverCandidates(msgs, statOpts)) {
      let groups = result.get(item.content);
      if (!groups) {
        groups = new Set();
        result.set(item.content, groups);
      }
      groups.add(key);
    }
  }
  return result;
}

/* ==========================================================================
 * 6. buildKnownWordSet —— 已知词集合合成
 * ========================================================================== */

/** 统计一个词出现在多少个「有统计数据的」群里。 */
function groupCountOf(value) {
  if (value == null) return 0;
  if (value instanceof Set) return value.size;
  if (Array.isArray(value)) return new Set(value.map(String)).size;
  if (value instanceof Map) return value.size;
  if (typeof value === 'number') return value;
  if (typeof value === 'object') {
    // 支持 { 'group:x': count } 这种带计数的 Map 结构
    if (typeof value.size === 'number' && !Array.isArray(value)) return value.size;
    return Object.keys(value).length;
  }
  return 0;
}

/**
 * 合成「已知词集合」：跨 ≥ minGroups 个群都高频的词 + 现有 confirmed 条目。
 *
 * @param {Array|Set|Map|object} confirmedEntries 已确认入库的黑话条目
 *        （支持字符串、{content}、Set、Map、{word:true} 等形态）
 * @param {Map|object} crossGroupStats crossGroupFrequency 的返回值
 * @param {number} [minGroups=3] 跨群阈值
 * @param {object} [opts] 预留；支持 minGroupEntries 覆盖 groupMinCount 语义
 * @returns {Set<string>} 归一化后的已知词
 */
export function buildKnownWordSet(confirmedEntries, crossGroupStats, minGroups = 3, opts = {}) {
  const known = new Set();
  const threshold = Math.max(1, Number(minGroups) || 1);

  // 1) 跨群通用词
  for (const [word, value] of dictEntries(crossGroupStats)) {
    if (!word) continue;
    const groups = groupCountOf(value);
    if (groups >= threshold) known.add(normalizeCandidate(word));
  }

  // 2) 已确认条目（人工确认过的一定算已知，不得重复入库）
  if (confirmedEntries) {
    if (confirmedEntries instanceof Map) {
      for (const [k, v] of confirmedEntries.entries()) {
        if (k != null) known.add(normalizeCandidate(k));
        if (typeof v === 'string') known.add(normalizeCandidate(v));
      }
    } else if (confirmedEntries instanceof Set) {
      for (const v of confirmedEntries) if (v != null) known.add(normalizeCandidate(v));
    } else if (Array.isArray(confirmedEntries)) {
      for (const item of confirmedEntries) {
        const word = item == null ? null : (
          typeof item === 'string' ? item : (item.content ?? item.word ?? item.text)
        );
        if (word != null) known.add(normalizeCandidate(word));
      }
    } else if (typeof confirmedEntries === 'object') {
      for (const [k, v] of Object.entries(confirmedEntries)) {
        known.add(normalizeCandidate(k));
        if (typeof v === 'string') known.add(normalizeCandidate(v));
      }
    }
  }
  return known;
}

/* ==========================================================================
 * 7. passSlangGate —— 入库闸门
 * ========================================================================== */

/** 控制字符 / 零宽 / 双向控制 / BOM：不允许进入候选库与 prompt。 */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/;

/** 模板 / HTML / shell / SQL 层面的明显注入字符。黑话里基本不会出现。 */
const INJECTION_LITERALS = ['<', '>', '`', '${', '$(', '{{', '}}', ';', '--'];

/** 释义字段名，兼容现有库与手工条目的字段习惯。 */
const MEANING_KEYS = ['meaning', 'definition', 'explain', 'explanation', 'gloss', 'desc', 'description'];

/** 从任意形态的 item 里取候选词。 */
function itemContent(item) {
  if (item == null) return '';
  if (typeof item === 'string') return item;
  const raw = item.content ?? item.word ?? item.text ?? item.term ?? '';
  return String(raw ?? '');
}

/** 从任意形态的 item 里取释义。 */
function itemMeaning(item) {
  if (item == null || typeof item === 'string') return '';
  for (const key of MEANING_KEYS) {
    const v = item[key];
    if (v == null) continue;
    if (Array.isArray(v)) {
      const joined = v.filter((x) => x != null).join(' ');
      if (joined.trim()) return joined;
    }
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

/** 判断候选是否整词由虚词构成（如「的了」「这个吧」），这类没有信息量。 */
function isParticleOnly(word) {
  const chars = Array.from(word);
  if (chars.length === 0) return false;
  return chars.every((c) => PARTICLE_CHARS.has(c));
}

/** 检测注入字符，返回命中的原因字符串或 null。 */
function detectInjection(text) {
  if (CONTROL_RE.test(text)) return 'control-or-invisible-char';
  for (const lit of INJECTION_LITERALS) {
    if (text.includes(lit)) return `literal:${lit}`;
  }
  return null;
}

/** 把任意形态的 known 归一成集合（内部用，兼容 Map/数组/对象）。 */
const EMPTY_SET = new Set();

function knownSetOf(known) {
  if (!known) return EMPTY_SET;
  return toSet(known);
}

/**
 * 入库前的最后一道闸门。返回结构化结果（不只是布尔），
 * 因为被拒时「为什么被拒」对调参与人审都重要。
 *
 * 注意：返回的是对象，不是布尔。需要布尔请用 isSlangGatePassed()。
 *
 * @param {object|string} item 至少包含 content 与 meaning
 * @param {Set|Map|Array|object} known 已知词（跨群通用词 + 已确认条目）
 * @param {object} [opts]
 * @returns {{ok:boolean, reasons:string[], content:string}}
 */
export function passSlangGate(item, known, opts = {}) {
  const reasons = [];
  const raw = itemContent(item);
  const content = raw.trim();

  if (!content) {
    return { ok: false, reasons: ['empty-content'], content: '' };
  }

  const norm = normalizeCandidate(content);
  const len = codePointLength(norm);
  const minLen = Number(opts.minLen ?? 2);
  const maxLen = Number(opts.maxLen ?? 6);
  const minMeaning = Number(opts.minMeaningLen ?? 4);

  // 1) 长度 2~6（按码点，中文按字）
  if (len < minLen || len > maxLen) reasons.push(`length-out-of-range:${len}`);

  // 2) 非纯数字
  if (PURE_NUMBER_RE.test(norm)) reasons.push('pure-number');

  // 3) 不在已知词表
  const knownSet = knownSetOf(known);
  if (knownSet.size > 0 && knownSet.has(norm)) reasons.push('known-word');

  // 4) 释义至少 4 个字（去空白后计）
  const meaning = itemMeaning(item);
  const meaningLen = codePointLength(meaning.replace(/[\s\u3000]+/g, ''));
  if (meaningLen < minMeaning) reasons.push(`meaning-too-short:${meaningLen}`);

  // 5) 不是常用虚词 / 不是纯虚词拼接 / 不是普通话常用词
  //    2026-12-09：新增 COMMON_WORDS 这一层。旧实现只有 FUNCTION_WORDS（虚词）与
  //    isParticleOnly（纯虚词拼接），实测漏放「感觉」「好了」「世界」「身体」这类常用词。
  if (FUNCTION_WORDS.has(norm)) reasons.push('function-word');
  else if (COMMON_WORDS.has(norm)) reasons.push('common-word');
  else if (isParticleOnly(norm)) reasons.push('particle-only');

  // 6) 无注入字符
  const injection = detectInjection(content);
  if (injection) reasons.push(injection);

  // 7) 不是刷屏重复
  if (isDegenerate(content)) reasons.push('degenerate-repeat');

  return { ok: reasons.length === 0, reasons, content };
}

/** passSlangGate 的布尔封装，方便写 if (isSlangGatePassed(...))。 */
export function isSlangGatePassed(item, known, opts = {}) {
  return passSlangGate(item, known, opts).ok;
}

/* ==========================================================================
 * 8. 对外导出汇总（供调试/复用；不属于必需接口）
 * ========================================================================== */

/**
 * 调试用：把一段文本切成候选片段（与 discoverCandidates 完全同一套规则）。
 * 只给测试与人工排查用，生产路径不要依赖。
 */
export function tokenizeText(text, opts = {}) {
  const o = resolveOpts({ ...opts, whitelist: false, known: null });
  const out = new Set();
  const prepared = prepareText(text, o);
  eachNgram(prepared, o, (w) => out.add(w));
  return Array.from(out);
}

export default {
  discoverCandidates,
  crossGroupFrequency,
  buildKnownWordSet,
  passSlangGate,
  isSlangGatePassed,
  tokenizeText,
  SLANG_WHITELIST,
  FUNCTION_WORDS,
  COMMON_WORDS,
};
