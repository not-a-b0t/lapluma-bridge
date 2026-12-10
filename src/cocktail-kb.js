// 调酒知识库检索（纯本地、无网络、无第三方依赖）。
//
// 设计要点：
// 1) **BM25 over 文档 = 一杯酒**：字段拼接成可检索文本（名字加权最高、配料次之、说明最弱），
//    并把「中→英别名」在检索期展开进查询，而不是把语料翻成中文——语料只有英文一份，
//    维护成本最低，问法却同时吃得下中英文。
// 2) **实体精确命中优先**：查询里出现酒名/配料名时先做精确/前缀匹配，BM25 只负责兜底，
//    避免「玛格丽特」被一堆无关酒名里的 "marg" 抢走。
// 3) **查询清洗**：QQ 群聊里会带「[CQ:at,qq=…]」「@某人」「帮我查一下」这类噪声，
//    还有整句口语（“有没有适合夏天的清爽一点的金酒配方”）。这里做分词 + 停用词剔除 +
//    中文 n-gram 兜底，保证口语句子也能落到关键词上。
// 4) **结果体量受控**：群聊上下文宝贵，默认只回 3 条、每条只回关键字段，调用方可用 limit 调。
import fs from 'node:fs';
import path from 'node:path';

const K1 = 1.2;
const B = 0.75;

// 中文停用词/口语壳：这些词出现频率高、区分度低，留着只会稀释 BM25。
const ZH_STOP = new Set([
  '的', '了', '吗', '呢', '吧', '啊', '呀', '哦', '嘛', '是', '有', '没', '和', '跟', '与', '就', '都', '也', '还',
  '我', '你', '他', '她', '它', '我们', '你们', '他们', '请问', '请', '问', '一下', '帮我', '帮忙', '给我', '我想',
  '想', '要', '推荐', '有没有', '有木有', '什么', '怎么', '怎样', '如何', '哪些', '哪个', '这个', '那个', '一个',
  '一杯', '点', '点单', '来', '说', '讲', '可以', '能', '会', '做', '调', '弄', '整', '搞', '玩意', '东西',
  '知道', '懂', '不', '别', '好', '很', '太', '比较', '一点', '一些', '现在', '今天', '晚上', '求', '谢谢',
]);

// 英文停用词：BM25 用。
const EN_STOP = new Set([
  'a', 'an', 'the', 'is', 'are', 'what', 'whats', 'how', 'to', 'make', 'do', 'you', 'i', 'me', 'my', 'can',
  'of', 'for', 'with', 'and', 'or', 'in', 'on', 'at', 'it', 'this', 'that', 'please', 'recipe', 'recipes',
  'drink', 'drinks', 'cocktail', 'cocktails', 'recommend', 'some', 'any', 'good', 'best', 'want', 'like',
  'have', 'has', 'get', 'give', 'tell', 'about', 'from', 'be', 'was', 'were', 'will', 'would', 'should',
]);

const CJK_RE = /[\u4e00-\u9fff]/;
const TOKEN_RE = /[a-z0-9]+|[\u4e00-\u9fff]+/g;

/**
 * 自建条目降权幅度。用在两处：
 * 1) comboQuery 排序：自建条目的「配料数优势」直接失效（否则「泥潭定制」两样料永远第一）
 * 2) qualityBonus / by-intent 打分：自建条目整体后移，让经典酒先上
 * 取 0.9 —— 比「3 样 vs 2 样」的差距大，比「IBA 加成 1.2」小，不足以否决但足以让位。
 */
const SELF_MADE_PENALTY = 0.9;

// 意图词：detectIntent 会把它们当筛选条件处理，检索时不该再作为普通词参与打分
// （否则「甜的」会命中名字里带 Sweet 的酒，「清爽」会命中任何说明里写了 refreshing 的酒）。
const INTENT_TOKENS = new Set([
  'sweet', 'fruity', 'sour', 'bitter', 'strong', 'boozy', 'refreshing', 'summer', 'frozen', 'blended',
  'mocktail', 'virgin', 'zero', 'alcohol', 'non', 'low', 'degree', 'proof',
  '甜', '甜甜', '果味', '酸', '苦', '烈', '度数高', '上头', '清爽', '夏天', '解暑', '冰爽', '冰沙',
  '打碎', '无酒精', '不喝酒', '不含酒精', '无酒', '低度', '不太烈', '轻一点', '淡一点', '零度',
]);

// 技法词：群友问「摇和的酒」「加冰的」时指的是**做法**，不是酒名。
// 旧行为：'shake' 直接进 BM25，于是命中所有叫 "xxx Shake" 的奶昔（Amaretto Shake /
// Fruit Shake / Banana Milk Shake）—— 那不是调酒。技法词单独走 instructions 字段匹配。
const TECHNIQUE_TOKENS = new Set([
  'shake', 'shaken', 'stir', 'stirred', 'build', 'blend', 'muddle', 'layer',
  '摇和', '摇匀', '搅拌', '直调', '加冰', '冰镇', '捣碎', '分层',
]);

// 泛化词：几乎每杯酒都沾边，留在查询里只会把 BM25 拉平（“鸡尾酒推荐”命中全部 623 杯）。
const GENERIC_TOKENS = new Set([
  'cocktail', 'cocktails', 'drink', 'drinks', 'recipe', 'recipes', 'alcoholic', 'mixed',
  '酒', '鸡尾酒', '配方', '做法', '调酒', '喝', '东西',
]);

/**
 * expand() 不展开的词。2026-12-08 实测分两类：
 * A) 22 个的词展开后会被 GENERIC/INTENT/TECHNIQUE 三重过滤全部筛掉，命中 0 款酒 ——
 *    展开纯属空转（好喝/推荐/做法/冰沙/搅拌/摇和/直调/基酒/五种杯型…）。
 * B) 少数词能命中 200+ 款酒（柠檬汁 312/630、加冰 273/630），BM25 区分度已归零，
 *    展开反而稀释核心词权重。
 * 注意：INTENT 锚点词（清爽/甜/酸/苦/烈/低度/度数/辛辣/无酒精）**不在**这里 ——
 * 它们要留在 zhIndex 里给 tokenize 做最长匹配锚点，删了会被切成「清」「爽」两个碎片，
 * 下游 detectIntent 的整词匹配就失效（实测「想喝点清爽的」走 by-intent 落 Gin Fizz/Mojito）。
 * 只是这 9 个词的英文 value 本来就被 INTENT_TOKENS 拦住，展开也没用，故一并跳过展开。
 */
const EXPAND_SKIP = new Set([
  '好喝', '推荐', '鸡尾酒', '基酒', '做法', '配方', '搅拌', '摇和', '直调', '冰沙',
  '高球杯', '古典杯', '可林杯', '马天尼杯', '铜杯',
  '度数', '低度', '烈', '酸', '甜', '苦', '清爽', '辛辣', '无酒精',
]);

/** 清洗群聊文本里的 CQ 码 / @ / 控制字符。 */
function stripNoise(text) {
  return String(text ?? '')
    .replace(/\[CQ:[^\]]*\]/gi, ' ')
    .replace(/@\S+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 分词：英文按词、中文按「最长匹配词表 → 双字 → 单字」的优先级切。
 * 中文没有空格，整句丢进倒排索引是查不到的，必须切；单字兜底保证冷僻词也能命中。
 */
function tokenize(text, aliasIndex) {
  const out = [];
  const lowered = stripNoise(text).toLowerCase();
  for (const chunk of lowered.match(TOKEN_RE) ?? []) {
    if (!CJK_RE.test(chunk)) {
      for (const w of chunk.split(/\s+/)) {
        if (w && w.length > 1 && !EN_STOP.has(w)) out.push(w);
      }
      continue;
    }
    // 中文段：先按已知词表最长匹配，切掉后再补双字/单字
    const covered = new Array(chunk.length).fill(false);
    const keys = [...aliasIndex.zhKeys].sort((a, b) => b.length - a.length);
    for (const key of keys) {
      let from = 0;
      for (;;) {
        const idx = chunk.indexOf(key, from);
        if (idx < 0) break;
        let free = true;
        for (let i = idx; i < idx + key.length; i++) if (covered[i]) { free = false; break; }
        if (free) {
          for (let i = idx; i < idx + key.length; i++) covered[i] = true;
          out.push(key);
        }
        from = idx + key.length;
      }
    }
    // 未被词表覆盖的连续片段：双字 + 单字（双字更适合表示“配料/动作”，单字兜底）
    let run = '';
    const flush = () => {
      if (!run) return;
      for (let i = 0; i < run.length - 1; i++) {
        const bi = run.slice(i, i + 2);
        if (!ZH_STOP.has(bi)) out.push(bi);
      }
      if (run.length === 1) out.push(run);
      run = '';
    };
    for (let i = 0; i < chunk.length; i++) {
      if (covered[i]) { flush(); continue; }
      // 单词停用（如“的”“吗”）
      const two = chunk.slice(i, i + 2);
      if (ZH_STOP.has(two)) { flush(); i += 1; continue; }
      run += chunk[i];
    }
    flush();
  }
  // 去掉单字中文停用词
  return out.filter((t) => !(t.length === 1 && CJK_RE.test(t) && ZH_STOP.has(t)));
}

/**
 * 归一化配料名：NFKC + 小写 + 非字母数字全折成空格 + 压缩空白。
 * 2026-12-08 实测：库里配料写 `Coca-Cola`（带连字符），按 `coca cola` 正查得 0 款；
 * 归一化后 12 款。所有配料键的读写都必须走这个函数，否则永远对不上。
 */
function normIngredient(x) {
  return String(x ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 配料家族：群友说的是粗粒度中文（「朗姆」「可乐」），库里存的是细粒度英文
 * （`Light rum` / `Dark rum` / `Coca-Cola`）。
 * 2026-12-08 实测：只查 `rum` 单键得 26 款，家族并集 116 款 —— Cuba Libre 用的是
 * Light rum，单键直接漏掉。所以族内必须取并集，族间取交集。
 * 用户写明细分（「黑朗姆」）时不走家族，直接收窄（见 resolveFamilies 的 specific 分支）。
 */
const INGREDIENT_FAMILIES = {
  rum: ['rum', 'light rum', 'dark rum', 'white rum', 'gold rum', 'spiced rum',
    '151 proof rum', 'malibu rum', 'anejo rum', 'a ejo rum', 'blackstrap rum', 'coconut rum'],
  cola: ['coca cola', 'cola', 'pepsi cola', 'coke'],
  lime: ['lime', 'lime juice', 'lime peel'],
  lemon: ['lemon', 'lemon juice', 'lemon peel'],
  orange: ['orange juice', 'orange', 'orange peel'],
  tonic: ['tonic water', 'tonic'],
  gin: ['gin'],
  vodka: ['vodka'],
  tequila: ['tequila'],
  whiskey: ['whiskey', 'whisky', 'bourbon', 'scotch', 'blended whiskey', 'rye whiskey'],
  cream: ['cream', 'heavy cream', 'light cream'],
  coffee: ['coffee', 'espresso', 'black coffee'],
  mint: ['mint', 'fresh mint'],
  pineapple: ['pineapple juice', 'pineapple'],
  coconut: ['coconut milk', 'coconut cream', 'coconut'],
  sugar: ['sugar', 'simple syrup', 'powdered sugar', 'cane sugar'],
  bitters: ['bitters', 'angostura bitters', 'orange bitters'],
  cream_soda: ['cream soda'],
  soda: ['soda water', 'club soda', 'soda'],
  ginger: ['ginger ale', 'ginger beer', 'ginger'],
};

/** 细分词：用户明确说了这些就不做家族泛化。 */
const SPECIFIC_INGREDIENTS = new Map([
  ['黑朗姆', ['dark rum']],
  ['白朗姆', ['light rum', 'white rum']],
  ['金朗姆', ['gold rum']],
  ['波本', ['bourbon']],
  ['苏格兰威士忌', ['scotch']],
  ['裸麦威士忌', ['rye whiskey']],
  ['浓缩咖啡', ['espresso']],
  ['柠檬汁', ['lemon juice']],
  ['青柠汁', ['lime juice']],
  ['菠萝汁', ['pineapple juice']],
  ['橙汁', ['orange juice']],
  ['椰奶', ['coconut milk', 'coconut cream']],
  ['苏打水', ['soda water', 'club soda', 'soda']],
  ['汤力水', ['tonic water', 'tonic']],
  ['姜汁汽水', ['ginger ale', 'ginger beer']],
  ['糖浆', ['simple syrup', 'sugar']],
  ['苦精', ['bitters']],
]);

export class CocktailKB {
  constructor(kbPath) {
    this.kbPath = kbPath;
    this.kb = null;
    this.zhIndex = new Map(); // 中文键 -> [英文词]
    this.ingredientByKey = new Map();
    this.drinkByName = new Map();
    this.docTokens = [];
    this.df = new Map();
    this.avgdl = 0;
    // 归一化正查索引：归一化配料名 -> Set(酒名小写)。
    // 2026-12-08：废弃静态 ingredients[].drinks 倒排表作为事实源 —— 实测 29/342 个键
    // 与正查不一致（gin 正查多 67 款、vodka 多 63 款），照它算交集会漏一大半。
    // 630 款酒遍历一次约 0.2ms，启动时重建代价可忽略。
    this.ingIndex = new Map();
  }

  /**
   * 自建条目判定。库里 TheCocktailDB 的 623 款是数字 id + 有 thumb；
   * 自建的 7 款是 `custom-<slug>` + 无 thumb（冰焰/关灯/教父/文明经典/荒野特调/
   * 泥潭定制/邪魔日出），配料 2~4 样、全是中文名。
   * 2026-12-08：用户要求「自建酒条目一定程度都需要降权」—— 它们配料太短，
   * 任何「A+B」组合里都会因为配料数少而排到最前，把真正的经典酒（Cuba Libre /
   * Screwdriver）挤掉。所以所有排序路径统一按 SELF_MADE_PENALTY 降级。
   */
  isSelfMade(d) {
    if (!d) return false;
    const id = String(d.id ?? '');
    if (id.toLowerCase().startsWith('custom-')) return true;
    // 兜底：无 thumb 且无数字 id 也按自建处理
    return !d.thumb && !/^\d+$/.test(id);
  }

  /** 统一降权后的排序键：自建条目整体后移。 */
  rankAdjust(d, base) {
    return this.isSelfMade(d) ? base - SELF_MADE_PENALTY : base;
  }

  load() {
    const raw = fs.readFileSync(this.kbPath, 'utf8');
    this.kb = JSON.parse(raw);
    for (const [zh, ens] of Object.entries(this.kb.aliases?.zh ?? {})) {
      this.zhIndex.set(zh, ens.map((e) => String(e).toLowerCase()));
    }
    for (const ing of this.kb.ingredients ?? []) {
      this.ingredientByKey.set(ing.key, ing);
    }
    for (const d of this.kb.drinks ?? []) {
      this.drinkByName.set(String(d.name).toLowerCase(), d);
    }
    this.buildIngredientIndex();
    this.buildIndex();
    return this;
  }

  /** 以 drinks[].ingredients 为单一事实源，重建归一化正查索引。 */
  buildIngredientIndex() {
    const idx = new Map();
    for (const d of this.kb.drinks ?? []) {
      const name = String(d.name ?? '').toLowerCase();
      if (!name) continue;
      for (const i of d.ingredients ?? []) {
        const k = normIngredient(i.name);
        if (!k) continue;
        if (!idx.has(k)) idx.set(k, new Set());
        idx.get(k).add(name);
      }
    }
    this.ingIndex = idx;
  }

  /** 某个归一化配料键用的所有酒名集合。 */
  drinksWithIngredient(key) {
    return this.ingIndex.get(normIngredient(key)) ?? new Set();
  }

  /** 别名展开：中文查询词 → 英文检索词（同时保留原中文词，两者都能命中）。 */
  expand(tokens) {
    const out = [...tokens];
    for (const t of tokens) {
      // 2026-12-08：纯噪声词不展开。它们要么被下游三重过滤（GENERIC/INTENT/TECHNIQUE）
      // 全部筛掉（22 个词命中 0 款酒），要么命中 200+ 款酒使 BM25 区分度归零
      // （柠檬汁 312/630、加冰 273/630）。实测 40 条真实情景只影响 1 条，而且是变好。
      if (EXPAND_SKIP.has(t)) continue;
      const ens = this.zhIndex.get(t);
      if (!ens) continue;
      for (const en of ens) {
        for (const w of en.split(/\s+/)) if (w && !EN_STOP.has(w)) out.push(w);
      }
    }
    return out;
  }

  /**
   * 解析查询里的配料实体：返回 [{ family | specific, keys }]。
   * 中文粗粒度（朗姆/可乐）走家族；用户写明细分（黑朗姆/柠檬汁）走精确收窄。
   * 同一个家族只算一个实体（「朗姆和黑朗姆」不算两个配料）。
   */
  resolveIngredients(zhTokens, expanded) {
    const found = [];
    const seen = new Set();
    const tokens = new Set([...zhTokens, ...expanded]);

    // 先收集细分词（优先级高，家族会被它覆盖）
    for (const [zh, keys] of SPECIFIC_INGREDIENTS) {
      if (!tokens.has(zh)) continue;
      const fam = `spec:${keys.join('|')}`;
      if (seen.has(fam)) continue;
      seen.add(fam);
      found.push({ kind: 'spec', keys, label: zh });
    }

    // 再收集家族（如果已命中同家族的细分词就跳过）
    for (const zh of zhTokens) {
      const ens = this.zhIndex.get(zh);
      if (!ens) continue;
      for (const [fam, keys] of Object.entries(INGREDIENT_FAMILIES)) {
        if (seen.has(`fam:${fam}`)) continue;
        // 中文词展开后要能对上这个家族里的某个键，或者中文词本身就是家族名
        const hitByAlias = zh === fam || ens.some((e) => keys.includes(normIngredient(e)));
        if (!hitByAlias) continue;
        // 已经被某个细分词覆盖（如「黑朗姆」→ dark rum），不再泛化到 rum 家族
        const coveredBySpec = found.some((f) => f.kind === 'spec'
          && f.keys.some((k) => keys.includes(normIngredient(k))));
        if (coveredBySpec) continue;
        seen.add(`fam:${fam}`);
        found.push({ kind: 'fam', keys, label: fam });
      }
    }
    return found;
  }

  /** 把解析出的配料实体转成「酒名集合」：族内并集。 */
  ingredientDrinkSet(ent) {
    const out = new Set();
    for (const k of ent.keys) {
      for (const n of this.drinksWithIngredient(k)) out.add(n);
    }
    return out;
  }

  /**
   * 组合反查：≥2 个互不重叠的配料实体 + （连接符 或 反查疑问）→ 族间交集。
   *
   * 2026-12-08 为什么必须有这一步：群友问「可乐和朗姆能调什么」，期望 Cuba Libre，
   * 线上返回 Citrus Coke / Cherry Rum —— 因为 by-name 先命中酒名就直接 return 了
   * （rum 命中 Cherry Rum、coke 命中 Citrus Coke），配料语义全丢。
   * 所以这里必须跑在 by-name **之前**，否则又是一段死代码。
   *
   * 判据（Gemini 50 轮给的口径，我用数据验过）：
   *   - 语义层必要：≥2 个配料实体（「这杯酒挺好喝的 是你自己想的配方吗」0 个实体，直接否决）
   *   - 句式层或意图层满足其一即可：连接符 `和/加/配/搭/与/跟/兑/+`
   *     或 反查疑问 `能调什么/做什么/叫什么/有什么酒` —— 是 OR 不是 AND，
   *     因为「朗姆配可乐」没有疑问词但 100% 是在问组合。
   */
  comboQuery(rawQuery, zhTokens, expanded) {
    const s = String(rawQuery ?? '').normalize('NFKC').toLowerCase();
    if (!s) return null;

    const ents = this.resolveIngredients(zhTokens, expanded);
    if (ents.length < 2) return null;

    const hasJoiner = /(和|加|配|搭|与|跟|兑|\+|\s+and\s+|\swith\s+)/u.test(s);
    const hasAsk = /(能调|能做|可以调|做什么|调什么|叫什么|叫什么酒|出什么|有什么酒|是啥|是什么酒)/u.test(s);
    if (!hasJoiner && !hasAsk) return null;

    // 族间交集：从最小的集合开始，逐步收窄
    const sets = ents.map((e) => this.ingredientDrinkSet(e)).filter((x) => x.size > 0);
    if (sets.length < 2) return null;
    sets.sort((a, b) => a.size - b.size);
    let inter = new Set(sets[0]);
    for (const st of sets.slice(1)) {
      const next = new Set();
      for (const n of inter) if (st.has(n)) next.add(n);
      inter = next;
      if (!inter.size) break;
    }
    if (!inter.size) return null;

    const drinks = [...inter]
      .map((n) => this.drinkByName.get(n))
      .filter(Boolean)
      .sort((a, b) => {
        // 排序：先把自建条目整体后移（2026-12-08 用户要求：自建条目一律降权）。
        // 否则「泥潭定制」只有 Dark rum + Cola 两样料，会永远排在 Cuba Libre 之前。
        const sa = this.isSelfMade(a) ? 1 : 0;
        const sb = this.isSelfMade(b) ? 1 : 0;
        if (sa !== sb) return sa - sb;
        // 同档内：配料数少的优先 —— 只用这两样料的酒才最贴题。
        // 实测「伏特加+橙汁」交集 22 款，Screwdriver（只有 Vodka + Orange juice
        // 两样）本该第一，之前按名字长度排被挤到第 4 名之外。
        const ca = (a.ingredients ?? []).length;
        const cb = (b.ingredients ?? []).length;
        if (ca !== cb) return ca - cb;
        const da = String(a.name).length;
        const db = String(b.name).length;
        return da - db || String(a.name).localeCompare(String(b.name));
      });
    return { drinks, entities: ents.map((e) => e.label) };
  }

  /** 文档文本：名字重复 3 次（强权重），配料名 2 次，其余 1 次。BM25 的 tf 会自然放大。 */
  docTextField(d) {
    const name = String(d.name ?? '').toLowerCase();
    const ings = (d.ingredients ?? []).map((i) => `${i.name} ${i.measure}`.toLowerCase()).join(' ');
    const ingsNames = (d.ingredients ?? []).map((i) => String(i.name).toLowerCase()).join(' ');
    const rest = [d.category, d.alcoholic, d.glass, d.instructions, (d.tags ?? []).join(' ')].join(' ').toLowerCase();
    return { name, ings, ingsNames, rest };
  }

  buildIndex() {
    const aliasIndex = { zhKeys: new Set(this.zhIndex.keys()) };
    // 酒名单词出现在多少个名字里：nameHits 用它判断「这个词有没有区分度」
    const wordDf = new Map();
    for (const d of this.kb.drinks ?? []) {
      const words = new Set(String(d.name).toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean));
      for (const w of words) wordDf.set(w, (wordDf.get(w) ?? 0) + 1);
    }
    this.nameWordDf = wordDf;
    let totalLen = 0;
    for (const d of this.kb.drinks ?? []) {
      const f = this.docTextField(d);
      // 加权拼接到 token 流里
      const tokens = [
        ...tokenize(f.name, aliasIndex), ...tokenize(f.name, aliasIndex), ...tokenize(f.name, aliasIndex),
        ...tokenize(f.ingsNames, aliasIndex), ...tokenize(f.ingsNames, aliasIndex),
        ...tokenize(f.rest, aliasIndex),
      ];
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      totalLen += tokens.length;
      this.docTokens.push({ drink: d, tf, len: tokens.length });
    }
    const n = this.docTokens.length || 1;
    this.avgdl = totalLen / n;
    this.N = n;
  }

  idf(term) {
    const df = this.df.get(term) ?? 0;
    // BM25 标准式（+0.5 平滑），df=0 时给一个小正值，避免负分
    return Math.log(1 + (this.N - df + 0.5) / (df + 0.5));
  }

  bm25(queryTokens) {
    const scores = [];
    const qset = [...new Set(queryTokens)];
    for (const doc of this.docTokens) {
      let score = 0;
      for (const term of qset) {
        const tf = doc.tf.get(term);
        if (!tf) continue;
        const denom = tf + K1 * (1 - B + B * (doc.len / this.avgdl));
        score += this.idf(term) * ((tf * (K1 + 1)) / denom);
      }
      scores.push({ doc, score });
    }
    return scores;
  }

  /**
   * 直接按酒名匹配。
   *
   * 旧实现的坑（评测里抓到的真实错例）：
   *   - 拿**整句**去 `name.includes(q)`：`"bloody mary"` 因为 4 字以上包含关系命中了
   *     `Mary Pickford`，把真正的 Bloody Mary 顶掉；
   *   - `nameWords.includes(q)` 让 `"mary"` 这样的**单词片段**也拿到高分。
   * 现在改成：整句与「酒名去掉修饰词后的主名」比对才算强命中，单词级只做弱命中，
   * 且要求该词不是通用词（cocktail/drink/martini 这种出现在几十个名字里的词没有区分度）。
   */
  nameHits(queryLower) {
    const q = queryLower.replace(/[^a-z0-9\u4e00-\u9fff ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!q) return [];
    // 查询里的通用词：参与匹配只会制造噪音，先剔除（保留原来的整句用于精确比对）
    const GENERIC = new Set(['cocktail', 'cocktails', 'drink', 'drinks', 'recipe', 'recipes', '酒', '鸡尾酒', '配方', '做法']);
    const qCore = q.split(' ').filter((w) => w && !GENERIC.has(w)).join(' ').trim();
    const hits = [];
    // 出现在多少个酒名里：>3 次视为通用词，不做单词级命中
    const wordDf = (w) => this.nameWordDf?.get(w) ?? 0;
    for (const d of this.kb.drinks ?? []) {
      const name = String(d.name).toLowerCase();
      const nameCompact = name.replace(/[^a-z0-9]+/g, '');
      const qCompact = q.replace(/[^a-z0-9]+/g, '');
      const nameWords = name.split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean);
      let rank = 0;
      if (name === q || (qCompact.length >= 4 && nameCompact === qCompact)) rank = 100;
      else if (qCore && name === qCore) rank = 98;
      else if (qCore && (name.startsWith(qCore + ' ') || name.endsWith(' ' + qCore))) rank = 88;
      else if (qCompact.length >= 4 && (nameCompact.startsWith(qCompact) || nameCompact.endsWith(qCompact))) rank = 70;
      else if (qCore && name.includes(' ' + qCore + ' ')) rank = 66;
      else if (qCore && nameWords.length && qCore.split(' ').length === 1
               && nameWords.includes(qCore) && wordDf(qCore) <= 3) rank = 55;
      if (rank) hits.push({ drink: d, rank });
    }
    return hits.sort((a, b) => b.rank - a.rank || a.drink.name.length - b.drink.name.length);
  }

  /** 配料实体命中：查询里出现配料名 → 反查用了它的酒。 */
  ingredientHits(queryTokens) {
    const found = [];
    for (const t of queryTokens) {
      const ing = this.ingredientByKey.get(t);
      if (!ing) continue;
      // 单字母/超短键噪音大（如 "a"），要求至少 3 字符或中英别名
      if (t.length < 3) continue;
      found.push({ token: t, ing });
    }
    return found;
  }

  /**
   * 剥掉「怎么调 / 怎么做 / 配方 / 做法」这类尾巴，只留酒名槽。
   * isAsk 只在真剥掉调酒尾巴时为真 —— 裸酒名不算调酒问法，避免「教父这部电影怎么样」
   * 被当成点单（2026-12-08）。
   */
  stripQueryTail(q) {
    const s = String(q || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    const lead = /^(?:请|麻烦|帮我|给我|能不能|可以)\s*/u;
    const tailRe = /\s*(?:怎么调|怎么做|怎么弄|如何调|如何做|的配方|配方|做法|能调吗|可以调吗|调法)\s*$/u;
    const order = /^(?:调一?[杯个]|来一?[杯个]|点一?[杯个]|要一?[杯个]|给我调|帮我调)\s*/u;
    let slot = s.replace(lead, '').replace(order, '').trim();
    let isAsk = /^(?:调一?[杯个]|来一?[杯个]|点一?[杯个]|要一?[杯个]|给我调|帮我调)/u.test(s) || lead.test(s);
    if (tailRe.test(slot)) { slot = slot.replace(tailRe, '').trim(); isAsk = true; }
    return { slot, isAsk };
  }

  /** 归一化键：NFKC + 小写 + 合并空白，保留连字符与数字（B-52 不能拆成 B 和 52）。 */
  exactKey(x) {
    return String(x || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /** 去标点紧凑键：B-52 → b52，让用户写 B52 也能命中。 */
  compactKey(x) {
    return String(x || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
  }

  /**
   * 精确酒名查找：输入一个**已经剥干净的酒名槽**，返回唯一的一款酒，否则 null。
   * 三条路：英文规范名直查 → 中文别名 → 紧凑键兜底。
   * 命中多款时只认名字最短的（Negroni 比 French Negroni 短），
   * 最短的并列同长则返回 null —— 宁可不给，不猜。
   */
  exactLookup(slot) {
    const key = this.exactKey(slot);
    if (!key) return null;
    const direct = this.drinkByName.get(key);
    if (direct) return direct;
    const ens = this.zhIndex.get(key);
    const found = [];
    if (ens && ens.length) {
      for (const en of ens) {
        const d = this.drinkByName.get(this.exactKey(en));
        if (d && !found.includes(d)) found.push(d);
      }
    }
    // 泛用后缀：「教父鸡尾酒」「玛格丽特这杯酒」—— 剥掉再试一次。
    // 只在带调酒语境时用（调用方已保证 askWine），裸「教父」不走这条。
    if (!found.length) {
      const bare = key.replace(/(?:鸡尾酒|这杯酒|的酒|一杯|饮品|酒)$/u, '').trim();
      if (bare && bare !== key) {
        const d2 = this.drinkByName.get(this.exactKey(bare));
        if (d2) found.push(d2);
        else {
          const en2 = this.zhIndex.get(this.exactKey(bare));
          if (en2) for (const en of en2) {
            const dx = this.drinkByName.get(this.exactKey(en));
            if (dx && !found.includes(dx)) found.push(dx);
          }
        }
      }
    }
    if (!found.length) {
      const ck = this.compactKey(slot);
      if (ck) {
        if (!this.byCompact) {
          this.byCompact = new Map();
          for (const d of this.kb.drinks ?? []) {
            const k = this.compactKey(d.name);
            if (k && !this.byCompact.has(k)) this.byCompact.set(k, d);
          }
        }
        const d = this.byCompact.get(ck);
        if (d) found.push(d);
      }
    }
    if (found.length === 1) return found[0];
    if (found.length === 0) return null;
    const sorted = found.slice().sort((a, b) => String(a.name).length - String(b.name).length);
    if (String(sorted[0].name).length === String(sorted[1].name).length) return null;
    return sorted[0];
  }

  /**
   * 主检索入口。
   * @returns {{query:string, kind:string, results:Array}}
   */
  search(rawQuery, { limit = 3 } = {}) {
    const clean = stripNoise(rawQuery);
    if (!clean) return { query: '', kind: 'empty', results: [] };
    const aliasIndex = { zhKeys: new Set(this.zhIndex.keys()) };
    const zhTokens = tokenize(clean, aliasIndex);
    const intent = this.detectIntent(clean, zhTokens);
    const expanded = this.expand(zhTokens)
      .filter((t) => !INTENT_TOKENS.has(t) && !GENERIC_TOKENS.has(t) && !TECHNIQUE_TOKENS.has(t));
    const qLower = clean.toLowerCase();
    const techniqueHit = this.hasTechnique(clean);

    const keep = (d) => this.matchIntent(d, intent);

    // 0) 组合反查（A+B 能调什么）：必须跑在 by-name 之前。
    //    2026-12-08：by-name 会让「朗姆」命中 Cherry Rum、「可乐」命中 Citrus Coke 然后直接
    //    返回，配料语义全丢 —— 实测 5 组组合问法 100% 答错（朗姆+可乐 该出 Cuba Libre，
    //    实际出 Citrus Coke）。这一步前置后配料交集才有机会执行。
    const combo = this.comboQuery(clean, zhTokens, expanded);
    if (combo && combo.drinks.length) {
      const picked = combo.drinks.filter(keep).slice(0, limit);
      if (picked.length) {
        return {
          query: clean,
          kind: 'by-combo',
          intent,
          entities: combo.entities,
          results: picked.map((d) => this.present(d)),
        };
      }
    }

    // 0) 精确酒名：只在「调酒问法」时启用（剥掉了怎么调/配方，或含酒类词）。
    //    命中就返回，kind 标成 by-exact 由调用方按最可信处理。
    //    2026-12-08：mai tai 怎么调 被明日方舟的山/焰尾@80 压过去，就是因为缺这一步。
    const { slot: exactSlot, isAsk } = this.stripQueryTail(clean);
    const askWine = isAsk || /酒|喝|调|杯|配方|鸡尾|基酒|饮/.test(String(clean || ''));
    if (askWine && exactSlot) {
      const exactDrink = this.exactLookup(exactSlot);
      if (exactDrink && keep(exactDrink)) {
        return { query: clean, kind: 'by-exact', intent, results: [this.present(exactDrink)], exact: true };
      }
    }

    // 1) 酒名实体（先过意图过滤：问“无酒精”时不会把 Bloody Mary 端上来）
    const nameHits = this.nameHits(qLower);
    // 中文问酒名：拿中文别名反查英文名。
    // 注意「鸡尾酒」这种别名展开成 'cocktail' 是**泛化词**，会让所有叫 “xxx Cocktail” 的酒
    // 拿到 90 分（评测里 “适合夏天的清爽鸡尾酒” 就是这样被 Abbey/Adios/Adonis 抢走的）。
    // 所以这里只接受“专有名词”级别的别名：展开后的英文不是泛化词，且酒名整体等于它或以它开头。
    const zhNameHits = [];
    for (const t of zhTokens) {
      const ens = this.zhIndex.get(t);
      if (!ens) continue;
      for (const en of ens) {
        if (GENERIC_TOKENS.has(en) || INTENT_TOKENS.has(en)) continue;
        if (en.split(' ').every((w) => GENERIC_TOKENS.has(w))) continue;
        // 2026-12-08：`en` 是已知配料键时不许走后缀匹配。
        // 「朗姆」展开成 rum → endsWith(' rum') 命中 Cherry Rum（rank 96）；
        // 「可乐」展开成 coke → 命中 Citrus Coke。配料词被当成酒名尾巴，by-name 直接
        // 短路返回，配料反查逻辑全废。整名相等（nm === en）仍然放行 —— 真有酒就叫 Rum 的另说。
        const enIsIngredient = this.ingIndex.has(normIngredient(en));
        for (const d of this.kb.drinks ?? []) {
          const nm = String(d.name).toLowerCase();
          if (nm === en) zhNameHits.push({ drink: d, rank: 100 });
          else if (!enIsIngredient && (nm.startsWith(en + ' ') || nm.endsWith(' ' + en))) {
            // 变体（"Blue Margarita" / "French Negroni"）必须排在正主之后：
            // 名词前后缀越短越接近正主，给一个低于 100 的分数按“附加词数量”递减。
            const extra = nm.split(/[\s-]+/).length - en.split(/[\s-]+/).length;
            zhNameHits.push({ drink: d, rank: Math.max(80, 96 - extra * 4) });
          }
        }
      }
    }
    const merged = new Map();
    for (const h of [...nameHits, ...zhNameHits]) {
      if (!keep(h.drink)) continue;
      // 技法词出现在查询里时，名字命中也必须满足技法（否则「摇和的酒」仍会端出
      // Amaretto Shake / Fruit Shake 这类奶昔——它们叫 Shake 但不是摇和技法）。
      if (techniqueHit && !this.matchTechnique(h.drink, techniqueHit)) continue;
      const key = h.drink.name;
      if (!merged.has(key) || merged.get(key).rank < h.rank) merged.set(key, h);
    }
    if (merged.size > 0) {
      // 2026-12-08：自建条目降权。自建酒名（冰焰/关灯/教父/文明经典/荒野特调/泥潭定制/
      // 邪魔日出）在 by-name 里和经典酒同 rank 时会靠名字短的运气挤进来，
      // 这里统一扣 SELF_MADE_PENALTY，让经典酒优先。
      const results = [...merged.values()]
        .map((h) => ({ h, r: this.rankAdjust(h.drink, h.rank) }))
        .sort((a, b) => b.r - a.r)
        .slice(0, limit)
        .map((x) => this.present(x.h.drink));
      return { query: clean, kind: 'by-name', intent, results };
    }

    // 2) BM25（意图过滤同样生效；口味意图作为软加分参与排序）。
    //    技法词（摇和/搅拌/加冰）已从 expanded 里剔除，只在 instructions 上单独匹配，
    //    避免把“xxx Shake”奶昔当成摇和鸡尾酒。
    const scored = this.bm25(expanded)
      .filter((s) => s.score > 0 && keep(s.doc.drink))
      .filter((s) => !techniqueHit || this.matchTechnique(s.doc.drink, techniqueHit))
      .map((s) => ({ ...s, score: s.score + this.intentBonus(s.doc.drink, intent) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    if (scored.length > 0) {
      return { query: clean, kind: 'keyword', intent, results: scored.map((s) => this.present(s.doc.drink)) };
    }

    // 3) 配料反查：给“用金酒能调什么”这类问题
    const ingHits = this.ingredientHits(expanded);
    if (ingHits.length) {
      const names = new Set();
      for (const h of ingHits) for (const n of h.ing.drinks) names.add(n);
      const results = [...names]
        .map((n) => this.drinkByName.get(String(n).toLowerCase()))
        .filter((d) => d && keep(d))
        .slice(0, limit)
        .map((d) => this.present(d));
      if (results.length) return { query: clean, kind: 'by-ingredient', intent, results };
    }

    // 4) 只有意图、没有实体（“推荐个无酒精的”“推个适合夏天的清爽的”）：
    //    按意图信号强度打分，而不是按名字长短/字母序 —— 旧写法直接切前 limit 个，
    //    于是「推荐一个甜的」稳定返回 A1 / GG / ABC（字母表前三杯），纯属噪音。
    if (Object.keys(intent).length > 0) {
      const scoredIntent = (this.kb.drinks ?? [])
        .filter(keep)
        .map((d) => {
          const bonus = this.intentBonus(d, intent);
          // 意图命中是**主信号**（×3），qualityBonus 只在并列时起作用。
          // 早先两者同权，导致「推荐一个甜的」被 Americano（无甜味、但 category 加成高）拿走。
          return { d, s: bonus * 3 + this.qualityBonus(d) };
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.d.name.localeCompare(b.d.name));
      const results = scoredIntent.slice(0, limit).map((x) => this.present(x.d));
      if (results.length) return { query: clean, kind: 'by-intent', intent, results };
    }

    return { query: clean, kind: 'none', intent, results: [] };
  }

  /**
   * 从查询里抽出“口味/属性”意图。这些词在群聊里是**筛选条件**，当成检索词只会
   * 命中一堆名字里带 sweet/refreshing 的酒（评测里“推荐一个甜的”就是被 Lassi - Sweet 抢走）。
   */
  detectIntent(text, zhTokens) {
    const t = String(text).toLowerCase();
    const tokens = new Set(zhTokens);
    const intent = {};
    const has = (...words) => words.some((w) => t.includes(w) || tokens.has(w));
    if (has('无酒精', '不喝酒', '不含酒精', '无酒', 'non alcoholic', 'non-alcoholic', 'mocktail', 'virgin', '零度')) {
      intent.nonAlcoholic = true;
    }
    if (has('低度', '不太烈', '轻一点', '淡一点', 'low alcohol', 'low-alcohol')) intent.lowAlcohol = true;
    if (has('烈', '度数高', '上头', 'strong', 'boozy')) intent.strong = true;
    if (has('清爽', '夏天', '解暑', '冰爽', 'refreshing', 'summer', '清爽型')) intent.refreshing = true;
    if (has('甜', '甜甜', '果味', 'sweet', 'fruity')) intent.sweet = true;
    if (has('酸', 'sour')) intent.sour = true;
    if (has('苦', 'bitter')) intent.bitter = true;
    if (has('冰沙', '打碎', 'frozen', 'blended')) intent.frozen = true;
    return intent;
  }

  /** 意图 → 文档过滤。没有意图时一律放行。 */
  matchIntent(d, intent) {
    if (!intent || !Object.keys(intent).length) return true;
    const alc = String(d.alcoholic ?? '').toLowerCase();
    const text = `${d.name} ${(d.tags ?? []).join(' ')} ${d.instructions ?? ''} ${(d.ingredients ?? []).map((i) => i.name).join(' ')}`.toLowerCase();
    if (intent.nonAlcoholic && /alcoholic/.test(alc) && !/non|no alcohol|virgin|zero/.test(alc)) return false;
    if (intent.frozen && d.category !== 'Frozen Drink' && !/(blend|frozen|crush|cracked ice)/.test(text)) return false;
    // 口味类只做**加分**，不做硬过滤 —— 甜/酸/清爽没有结构化字段，硬过滤会误杀
    return true;
  }

  /**
   * 查询里的技法词 → 归一化的英文技法名（摇和→shake、搅拌→stir、加冰→on the rocks）。
   * 返回 null 表示查询没提技法。
   */
  hasTechnique(text) {
    const t = String(text).toLowerCase();
    if (/摇和|摇匀|shak/.test(t)) return 'shake';
    if (/搅拌|stir/.test(t)) return 'stir';
    if (/加冰|on the rocks|over ice/.test(t)) return 'ice';
    if (/直调|build/.test(t)) return 'build';
    if (/捣碎|muddle/.test(t)) return 'muddle';
    if (/分层|layer/.test(t)) return 'layer';
    return null;
  }

  /** 技法匹配：看 instructions 正文与杯型，不看酒名（名字里的 Shake 是奶昔）。 */
  matchTechnique(d, technique) {
    const text = `${d.instructions ?? ''} ${d.glass ?? ''}`.toLowerCase();
    switch (technique) {
      case 'shake': return /shake/.test(text);
      case 'stir': return /stir/.test(text);
      case 'ice': return /(ice|rocks)/.test(text);
      case 'build': return /(pour|build)/.test(text);
      case 'muddle': return /muddle/.test(text);
      case 'layer': return /layer/.test(text);
      default: return true;
    }
  }

  /**
   * 口味/属性加分。设计教训（评测连错两轮）：
   *   第一版把 juice/liqueur 都算“甜”，结果 407/623 杯全都加分、全员并列，
   *   排序退化成字母序（Americano/Aviation/Bacardi…），跟“甜的”毫无关系。
   * 现在按**信号强度分级**：
   *   3 分 = 名字/标签里直接写了该属性（"Sweet Bananas"、"Frozen Daiquiri"、tag=sweet）
   *   2 分 = 主料就是该属性的典型载体（糖浆/奶油/椰奶、青柠/柠檬为唯一酸源等）
   *   1 分 = 做法/说明里提到
   * 并列时再交给 qualityBonus。
   */
  intentBonus(d, intent) {
    if (!intent) return 0;
    const name = String(d.name ?? '').toLowerCase();
    const tags = (d.tags ?? []).join(' ').toLowerCase();
    const ing = (d.ingredients ?? []).map((i) => `${i.name}`).join(' ').toLowerCase();
    const instr = String(d.instructions ?? '').toLowerCase();
    const cat = String(d.category ?? '').toLowerCase();

    // 名字/标签命中：最强信号
    const strong = (re) => (re.test(name) || re.test(tags) ? 3 : 0);
    // 主料命中：中等信号
    const medium = (re) => (re.test(ing) ? 2 : 0);
    // 说明命中：弱信号
    const weak = (re) => (re.test(instr) ? 1 : 0);
    const best = (...scores) => Math.max(0, ...scores);

    let bonus = 0;
    if (intent.sweet) {
      // 真正“甜”的载体：糖浆、蜂蜜、奶油、椰奶、利口酒、果汁都算，但要有一定占比
      bonus += best(
        strong(/sweet|dessert|cream|liqueur|sangria/),
        medium(/(sugar|syrup|grenadine|honey|cream|coconut|chocolate|vanilla|triple sec|amaretto|baileys|kahlua|midori|chambord)/),
        weak(/sweet/),
      );
      // 只靠“juice”不算甜：太多酒有果汁了
    }
    if (intent.sour) {
      bonus += best(
        strong(/sour|margarita|daiquiri|caipirinha|gimlet|collins|fizz/),
        medium(/(lemon|lime|grapefruit)/),
        weak(/sour/),
      );
    }
    if (intent.bitter) {
      bonus += best(
        strong(/bitter|negroni|americano|spritz/),
        medium(/(campari|aperol|tonic|angostura|bitters|grapefruit|quinine)/),
        weak(/bitter/),
      );
    }
    if (intent.refreshing) {
      bonus += best(
        strong(/fizz|collins|highball|cooler|spritz|mojito|tonic|refreshing|summer/),
        medium(/(soda|tonic|mint|lime|lemon|ice|cucumber|watermelon)/),
        weak(/refreshing|cold/),
      );
      // 冰饮加分：冷藏/加冰的更“清爽”
      if (/highball|collins|cocktail glass/.test(String(d.glass ?? '').toLowerCase())) bonus += 1;
    }
    if (intent.frozen) {
      bonus += best(strong(/frozen|ice|slush/), 0, weak(/blend|frozen/));
      if (/frozen/.test(cat)) bonus += 3;
    }
    if (intent.strong) {
      bonus += best(
        strong(/shot|long island|zombie|negroni|martini|sazerac|manhattan/),
        medium(/(rum|vodka|gin|tequila|whiskey|whisky|bourbon|brandy|cognac|absinthe|151 proof)/),
        weak(/strong/),
      );
    }
    if (intent.lowAlcohol) {
      // 低度：无/弱基酒、含大量软饮或果汁
      const soft = /(soda|tonic|juice|water|lemonade|ginger ale|cola|sprite|7-up)/.test(ing);
      bonus += (soft ? 2 : 0) + (/non alcoholic/.test(String(d.alcoholic ?? '').toLowerCase()) ? 1 : 0);
    }
    return bonus;
  }

  /**
   * “是不是一杯正经调酒”的兜底加分。
   *
   * 用途：意图检索没有实体词时，需要从 600+ 杯里挑几杯代表。只按意图关键词打分会把
   * Smoothie / 冰沙 / 家用饮品推上来（它们配料里同样有 juice / sugar）。
   * 这里给“鸡尾酒/经典”类更强权重：category 为 Cocktail/Ordinary Drink/Shot、
   * 带 IBA 标签、或含烈酒基酒的加分；含 ice-cream/yoghurt 的“饮品”扣分。
   */
  qualityBonus(d) {
    let s = 0;
    const cat = String(d.category ?? '');
    if (/^(Cocktail|Ordinary Drink|Shot|Punch)/i.test(cat)) s += 1.0;
    if (d.iba) s += 1.2;
    const text = (d.ingredients ?? []).map((i) => i.name).join(' ').toLowerCase();
    if (/(ice cream|ice-cream|yoghurt|yogurt|smoothie)/.test(text)) s -= 1.5;
    if (/(gin|vodka|rum|tequila|whiskey|whisky|bourbon|brandy|cognac|champagne|liqueur|vermouth)/.test(text)) s += 0.8;
    // 2026-12-08：自建条目统一降权（用户要求）。它们是 2~4 样料的自拟配方，
    // 在 by-intent 与 keyword 并列时不该压过 TheCocktailDB 的经典酒。
    if (this.isSelfMade(d)) s -= SELF_MADE_PENALTY;
    return s;
  }

  /** 输出裁剪：只给模型真正会用的字段，控制 token。 */
  present(d) {
    return {
      name: d.name,
      zh: this.zhNameOf(d.name),
      category: d.category || undefined,
      glass: d.glass || undefined,
      alcoholic: d.alcoholic || undefined,
      ingredients: (d.ingredients ?? []).slice(0, 10).map((i) => (i.measure ? `${i.measure} ${i.name}` : i.name)),
      method: d.instructions || undefined,
    };
  }

  zhNameOf(name) {
    const nm = String(name).toLowerCase();
    for (const [zh, ens] of this.zhIndex.entries()) {
      if (ens.some((en) => en === nm)) return zh;
    }
    return undefined;
  }
}

export function loadKB(kbPath) {
  return new CocktailKB(kbPath).load();
}
