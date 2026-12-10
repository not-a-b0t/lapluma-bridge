// 快速通道直连知识库（ESM，零第三方依赖，只用 node:sqlite + 已有 JSON 库）。
//
// 为什么要有这个：
//   快速通道（ssll deepseek-v4-flash）问「M7 堤风枪管加多少射程」只能靠印象，答不出就编。
//   满血通道有 MCP，但每次几万 token。这里是中间那条路——本地 SQLite 直查，
//   一次 20~60ms，结果塞进 user prompt 的【搜到的资料】段，或者她的「知道的事」里。
//
// 设计依据（arXiv:2508.02016「Amadeus」，RAG-based role-playing agent）：
//   1) 库里没有答案时，naive RAG 会硬用不相关的块 → 幻觉。所以低分一律不注入。
//   2) 检索到的东西要转成「她知道的事实」，不是让她复述原文段落。
//      所以只给 title + 精简正文，不给「以下是资料，请总结」的架子。
//   3) 命中不了但看起来像库里的东西 → 别硬答，回给上层去问一句「你说的是哪个」。
//
// 用法：
//   import { searchAll, looksLikeKbQuestion, isStrongKbIntent } from './fast-kb.js'
//   const r = await searchAll('M7堤风枪管加多少射程')   // → { picked: [...], best, byKb }

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DSH_ROOT = 'C:\\Users\\Administrator\\.dsh';

const KB_DEFS = [
  { id: 'arknights', label: '明日方舟', file: path.join(DSH_ROOT, 'arknights-rag', 'arknights.db') },
  { id: 'endfield', label: '终末地', file: path.join(DSH_ROOT, 'endfield-rag', 'endfield.db') },
  { id: 'deltaforce', label: '三角洲', file: path.join(DSH_ROOT, 'deltaforce-rag', 'deltaforce.db') },
  { id: 'pokemon', label: '宝可梦', file: path.join(DSH_ROOT, 'pokemon-rag', 'pokemon.db') },
  { id: 'bangdream', label: 'BanG Dream', file: path.join(DSH_ROOT, 'bangdream-rag', 'bangdream.db') },
  { id: 'jjk', label: '咒术回战', file: path.join(DSH_ROOT, 'jjk-rag', 'jjk.db') },
];

const COCKTAIL_KB_PATH = 'C:\\qq-bridge\\data\\cocktail-kb.json';
const COCKTAIL_MODULE = 'file:///C:/qq-bridge/src/cocktail-kb.js';

/** 低于这个分数不算命中。Amadeus 的教训：宁可不注入，也别拿不相关的块硬凑。
 *  实测标定（2026-11-18）：真命中落在 62~84；只靠一个中文单字擦到的「噪声命中」固定 34。
 *  60 正好把两者劈开。 */
export const SCORE_FLOOR = 60;

/** 多实体：一句话里点了两三个对象（「A 和 B 谁更强」），整句排名只会保住一个。
 *  2026-11-26 事故：「五条悟和宿傩哪个更强」只捞出五条悟，宿傩因为名字是「两面宿傩」、
 *  「宿傩」只是句中 bigram 得 32 分，被 60 门线丢掉。
 *  做法：只认明确的比较/列举句式 → 按槽精确查 → 每槽一条，不改 SCORE_FLOOR，不动普通评分。 */
const ENTITY_ALIASES = {
  jjk: { '宿傩': '两面宿傩' },
  arknights: { '潘乔': '潘乔·萨拉斯', '埃内斯托': '龙舌兰', '拉菲艾拉': '羽毛笔' },
};

export function parseMultiEntityQuery(raw) {
  const s = String(raw || '').replace(/[？?！!。，,；;~\s]+$/g, '').trim();
  if (!s || [...s].length > 60) return null;
  let m = /^(.{2,24}?)\s*(?:vs\.?|VS\.?|对比)\s*(.{2,24}?)$/.exec(s);
  if (m) return [m[1].trim(), m[2].trim()].filter(Boolean);
  m = /^(.{2,40}?)\s*分别(?:是|为|有|指|叫|都)/.exec(s);
  if (m) {
    const parts = m[1].split(/[、,，和跟与]/).map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 2 && parts.length <= 3) return parts;
  }
  if (!/(?:谁|哪个|哪一个)[^。]{0,4}(?:更强|厉害|强些|强一点|弱|赢)|有什么区别|有啥区别|区别在哪|相比|比一比/.test(s)) return null;
  m = /^(.{2,24}?)\s*(?:和|跟|与)\s*(.{2,24}?)(?:谁|哪个|那|更|最|有啥|有什么|区别|对比|比|厉害|强|弱).*$/.exec(s);
  if (!m) return null;
  const a = m[1].trim();
  const b = m[2].trim();
  if (!a || !b || a === b) return null;
  return [a, b];
}

function exactNameRows(db, name) {
  try {
    return db.prepare('SELECT rid, name FROM names WHERE lower(name) = lower(?)').all(name);
  } catch {
    return [];
  }
}

function resolveSlotInDb(def, slot) {
  const db = getConn(def);
  if (!db) return null;
  let rows = exactNameRows(db, slot);
  if (rows.length !== 1) {
    const alias = (ENTITY_ALIASES[def.id] || {})[slot];
    if (alias) rows = exactNameRows(db, alias);
  }
  if (rows.length !== 1) return null;
  return { rid: rows[0].rid, name: String(rows[0].name || slot) };
}

/** 全部槽都能在同一个库里精确落到不同条目才返回；解析不全、或两个库都能解析，一律回普通路径。 */
function resolveMultiEntity(q) {
  const slots = parseMultiEntityQuery(q);
  if (!slots || slots.length < 2) return null;
  const cands = [];
  for (const def of KB_DEFS) {
    const got = [];
    for (const slot of slots) {
      const hit = resolveSlotInDb(def, slot);
      if (!hit) { got.length = 0; break; }
      got.push(hit);
    }
    if (got.length !== slots.length) continue;
    if (new Set(got.map((g) => g.rid)).size !== got.length) continue;
    cands.push({ def, got });
  }
  if (cands.length !== 1) return null;
  const { def, got } = cands[0];
  const db = getConn(def);
  if (!db) return null;
  const perCap = got.length >= 3 ? 110 : 160;
  const hits = [];
  for (const g of got) {
    let d = null;
    try { d = db.prepare('SELECT title, body FROM docs WHERE rid = ?').get(g.rid); } catch { d = null; }
    if (!d) return null;
    hits.push({ kb: def.id, kbLabel: def.label, title: String(d.title || g.name), body: snippet(d.body, perCap), score: 150, multi: true, perCap });
  }
  return hits;
}

const conns = new Map();
let cocktail = null;
let cocktailLoading = null;

function getConn(def) {
  if (conns.has(def.id)) return conns.get(def.id);
  try {
    const db = new DatabaseSync(def.file, { readOnly: true });
    conns.set(def.id, db);
    return db;
  } catch {
    conns.set(def.id, null);
    return null;
  }
}

/** 与各库 search.mjs 的 tokenize 同算法：latin 整段累积，中文逐字。 */
export function tokenize(text) {
  const t = String(text ?? '').toLowerCase();
  const parts = [];
  let latin = '';
  for (const ch of t) {
    if (/[0-9a-z_.-]/.test(ch)) { latin += ch; continue; }
    if (latin) { parts.push(latin); latin = ''; }
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) parts.push(ch);
  }
  if (latin) parts.push(latin);
  return parts;
}

/** 去掉 QQ 消息壳和口语外壳，留下可能是实体名的部分。 */
export function cleanQuery(raw) {
  let s = String(raw ?? '');
  // 2026-12-08：群里 @ 机器人常带 markdown 形态
  //   [@某人](mqqapi://markdown/mention?at_type=1&at_tinyid=1062518318)
  //   @[某人][](%7B%22version%22%3A2%7D)
  // 旧清洗只按 \s 切 @，残下 "ion%22%3A2%7D)" 这种碎片，
  // 「招式记录２２」@78 就是这么被命中的。必须在通用 @ 规则之前整段剥掉。
  s = s.replace(/\[[^\]]*\]\([^)]*\)/g, ' ');
  s = s.replace(/@?\[[^\]]*\]\[\]/g, ' ');
  s = s.replace(/%7B[^\s]*%7D/gi, ' ');
  s = s.replace(/\[CQ:[^\]]*\]/g, ' ');
  s = s.replace(/@\S{1,20}/g, ' ');
  s = s.replace(/[（(][^）)]{0,20}[）)]/g, ' ');
  s = s.replace(/^(那个|请问|帮我|帮忙|给我|我想|想问|问一下|查一下|查查|说说|讲讲|介绍下)+/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

const STOP_TOKENS = new Set([
  '的', '了', '吗', '呢', '吧', '啊', '呀', '哦', '嘛', '是', '有', '没', '和', '跟', '与', '就', '都', '也', '还',
  '我', '你', '他', '她', '它', '什么', '怎么', '怎样', '如何', '哪些', '哪个', '这个', '那个', '一个', '一下',
  '多少', '几个', '在哪', '哪里', '最高', '最低', '是不是', '有没有', '能不能', '可以', '能', '会', '谁',
]);

export function usefulTokens(q) {
  return tokenize(q).filter((t) => t.length > 0 && !STOP_TOKENS.has(t));
}

/** 标题按类型偏置：聊天问设定时，剧情/干员/人物该排前面，关卡/材料/语音是噪声源。
 *  2026-11-29：「多索雷斯是个什么样的地方」三条并列 94 分，先撞上「材料 · 家具收藏包」和
 *  「关卡 · KR-4」，21 条剧情一条都进不了 picked。语音占全库 18,351/27,315，是最大噪声。 */
const TITLE_BIAS = [
  [/^剧情\s*·/, 30],
  [/^干员\s*·/, 6],
  [/^人物\s*·/, 6],
  [/^模组\s*·/, -6],
  [/^语音\s*·/, -16],
  [/^敌人\s*·/, -16],
  [/^技能\s*·/, -18],
  [/^关卡\s*·/, -18],
  [/^材料\s*·/, -20],
];

function titleBias(title) {
  const t = String(title || '');
  for (const [re, d] of TITLE_BIAS) if (re.test(t)) return d;
  return 0;
}

/** 并列提问：「多索雷斯和玻利瓦尔有什么关系」「潘乔跟龙舌兰是什么关系」。
 *  两个关键词分别查一次，各保一条，不然高分的一方会把另一方挤掉。 */
export function splitCoKeywords(raw) {
  const s = cleanQuery(raw).replace(/[？?！!。，,；;~\s]+$/g, '').trim();
  if (!s || [...s].length > 50) return null;
  if (!QUESTION_HINT_RE.test(s)) return null;
  const m = /^([^，。！？、]{2,16}?)\s*(?:和|跟|与)\s*([^，。！？、]{2,16}?)\s*(?:之间|有什么|有啥|是什么|谁|哪个|怎么|为什么|关系|区别)/.exec(s);
  if (!m) return null;
  const a = m[1].trim();
  const b = m[2].trim();
  if (!a || !b || a === b) return null;
  const PRONOUN = /^(?:你|我|他|她|它|咱|我们|你们|他们|她们)/;
  if (PRONOUN.test(a) || PRONOUN.test(b)) return null;
  return [a, b];
}

function snippet(body, cap) {
  const flat = String(body || '').replace(/\n+/g, ' ').trim();
  if (flat.length <= cap) return flat;
  return flat.slice(0, cap) + '…';
}

/** 单库检索：名字层（精确 → 拉丁词/中文 bigram → title 中段）优先，FTS 兜底。 */
function searchOne(def, q) {
  const db = getConn(def);
  if (!db || !q) return [];
  const out = new Map();
  const bump = (rid, s) => {
    const cur = out.get(rid) || 0;
    if (s > cur) out.set(rid, s);
  };

  // 0) 已知别名：简称 → 全名。「潘乔是谁」要落到「潘乔·萨拉斯」，
  //    不能被同前缀的「潘乔的爆破艇」抢走（2026-11-29）。
  try {
    const aliasMap = ENTITY_ALIASES[def.id] || {};
    for (const [short, full] of Object.entries(aliasMap)) {
      if (!q.includes(short)) continue;
      const rows = exactNameRows(db, full);
      if (rows.length === 1) bump(rows[0].rid, 88);
    }
  } catch { /* 别名表缺了就跳过 */ }

  // 1) 精确/包含：整串查询里带着某个实体名
  try {
    const rows = db.prepare(
      "SELECT rid, name FROM names WHERE instr(lower(?), lower(name)) > 0 ORDER BY length(name) DESC LIMIT 12"
    ).all(q);
    for (const r of rows) {
      const n = String(r.name || '');
      const nLen = [...n].length;
      if (nLen < 2) continue;
      // 2 字名字在任何一句闲聊里都能撞上（「人家点单呢啊」→「人家」→ 66 分，
      // 越过 60 门线把「关卡 · CE-1 私人家具押运」塞进 prompt），只给门线以下的分。
      bump(r.rid, n === q ? 150 : nLen <= 2 ? 44 : 60 + Math.min(40, nLen * 3));
    }
  } catch { /* names 表缺失就跳过 */ }

  const toks = usefulTokens(q);
  const cnChars = [...q].filter((c) => /[\u4e00-\u9fff]/.test(c));

  // 2) 模糊名字层：拉丁词 + 中文 bigram，按命中个数计分。
  //    没有这层，「M7堤风枪管」对不上「M7堤风超长枪管组合」（中间隔着「超长」），
  //    「应龙护手」也一样。实测命中 2 个 bigram 起才可靠（2026-11-18）。
  const probes = [];
  for (const t of toks) if (t.length >= 2 && /[a-z0-9]/.test(t)) probes.push(t);
  for (let k = 0; k + 1 < cnChars.length; k += 1) probes.push(cnChars[k] + cnChars[k + 1]);
  if (probes.length) {
    const hitMap = new Map(); // rid -> { c, latin, minLen, head }
    // 查询开头两个字组成的 bigram 才是「主体」。「给我调一杯…」里的「一杯」不算主体，
    // 否则会擦到「再来一杯！自助饮品机」（2026-11-18）。
    const headGram = cnChars.length >= 2 ? cnChars[0] + cnChars[1] : '';
    const stmt = db.prepare('SELECT DISTINCT rid, name FROM names WHERE instr(lower(name), lower(?)) > 0 LIMIT 30');
    for (const p of probes.slice(0, 14)) {
      const isLatin = /[a-z0-9]/.test(p);
      const isHead = p.length === 2 && p === headGram;
      let rows = [];
      try { rows = stmt.all(p); } catch { continue; }
      for (const r of rows) {
        const cur = hitMap.get(r.rid) || { c: 0, latin: 0, minLen: 99, head: false, headPrefix: false };
        cur.c += 1;
        if (isLatin) cur.latin = 1;
        if (isHead) {
          cur.head = true;
          if (String(r.name || '').toLowerCase().startsWith(p)) cur.headPrefix = true;
        }
        cur.minLen = Math.min(cur.minLen, [...String(r.name || '')].length);
        hitMap.set(r.rid, cur);
      }
    }
    for (const [rid, h] of hitMap) {
      if (h.c >= 2) bump(rid, 40 + h.c * 18);                       // 多个 bigram 都中，最可靠
      else if (h.latin) bump(rid, 78 - Math.min(18, Math.max(0, h.minLen - 6) * 2)); // AKM → AKM突击步枪，短名优先
      else if (h.head && h.headPrefix && h.minLen <= headGram.length + 4) bump(rid, 70); // 潘乔 → 潘乔·萨拉斯（简称正好是全名前缀）
      else if (h.head && h.minLen >= 3 && h.minLen <= 5) bump(rid, 66); // 宿傩 → 两面宿傩（主体简称落到全名）；名太长说明只是句首两个字擦到
      else bump(rid, 32);                                           // 只在句子中间擦到一个 bigram，低分
    }
  }

  // 3) title 中段：干员的中文名常只存在 docs.title 里（names 表存的是 Ch'en / Exusiai）。
  //    「陈的档案」走这条才能落到「干员 · 陈（6★近卫）」。
  //    只拿查询的开头几个字去试「· <前缀>（」，绝不能拿任意单字去比首字——
  //    那样「塔卫二」「水箭龟」「宿傩」「秘密」全会擦到「塔纳托斯」「水灯心」「宿主士兵」「秘杖」（2026-11-18）。
  if (cnChars.length) {
    const prefixes = [];
    const head = cnChars.slice(0, 5);
    for (let n = head.length; n >= 1; n -= 1) prefixes.push(head.slice(0, n).join(''));
    for (const pre of prefixes) {
      try {
        const rows = db.prepare(
          "SELECT rid FROM docs WHERE instr(title, ' · ') > 0 AND substr(title, instr(title, ' · ') + 3) LIKE ? || '（%' LIMIT 6"
        ).all(pre);
        // 前缀越短越可能是巧合，分数递减；整串命中给最高
        const bonus = pre === q ? 175 : pre.length >= 3 ? 120 : pre.length === 2 ? 95 : 70;
        for (const r of rows) bump(r.rid, bonus);
      } catch { /* 没有这种 title 格式的库跳过 */ }
    }
  }

  // 4) FTS 兜底
  if (toks.length) {
    const match = toks.map((t) => '"' + t.replace(/"/g, '') + '"').join(' OR ');
    // 中文单字极易擦到无关文档（「射」能命中任意含「射」的语音），只给零头。
    // 拉丁词和 ≥2 字的中文 token 才有区分度。实测：不加这层，「M7堤风枪管」会稳定命中
    // 明日方舟的新年祝福语音，得分恰好 34，看起来像命中其实是噪声（2026-11-18）。
    const strongTok = toks.some((t) => t.length >= 2);
    const ftsCap = strongTok ? 34 : 12;
    try {
      const rows = db.prepare(
        'SELECT rowid AS rid FROM fts WHERE fts MATCH ? ORDER BY bm25(fts, 4.0, 1.0) LIMIT 10'
      ).all(match);
      rows.forEach((r, i) => bump(r.rid, Math.max(4, ftsCap - i * 3)));
    } catch { /* MATCH 语法出错就只靠名字层 */ }
  }

  if (!out.size) return [];
  const docStmt = db.prepare('SELECT title, body FROM docs WHERE rid = ?');
  const hits = [];
  for (const [rid, score] of out) {
    try {
      const d = docStmt.get(rid);
      if (!d) continue;
      const title = String(d.title || '');
      hits.push({ kb: def.id, kbLabel: def.label, title, body: snippet(d.body, 700), score: Math.max(1, score + titleBias(title)) });
    } catch { /* 单条失败跳过 */ }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, 3);
}

async function getCocktailKB() {
  if (cocktail) return cocktail;
  if (cocktailLoading) return cocktailLoading;
  cocktailLoading = (async () => {
    try {
      const m = await import(COCKTAIL_MODULE);
      cocktail = m.loadKB(COCKTAIL_KB_PATH);
      return cocktail;
    } catch {
      cocktail = null;
      return null;
    }
  })();
  const r = await cocktailLoading;
  cocktailLoading = null;
  return r;
}

function formatCocktailHit(d) {
  const parts = [];
  if (d.zh) parts.push(d.zh);
  if (Array.isArray(d.ingredients) && d.ingredients.length) parts.push('配料：' + d.ingredients.join('、'));
  if (d.method) parts.push('做法：' + String(d.method).slice(0, 200));
  return parts.join('。');
}

/**
 * 检索全部库（含调酒 JSON）。
 * @returns {Promise<{hits:Array,best:number,top:object|null,picked:Array,byKb:object,query:string}>}
 */
export async function searchAll(rawQuery, opts = {}) {
  const q = cleanQuery(rawQuery);
  const limit = Math.max(1, Math.min(3, Number(opts.limit) || 2));
  const hits = [];
  if (!q) return { hits, best: 0, top: null, picked: [], byKb: {}, query: q };

  // 0) 调酒精确短路（2026-12-08）。
  //    「mai tai 怎么调」在库里能精确落到 Mai Tai，但六库检索里明日方舟的「山@80 / 焰尾@78」
  //    分数更高，结果端上来两条干员档案 —— 明明有这杯酒，却被无关游戏条目挤掉。
  //    明确调酒问法 + 精确命中唯一一款时，直接返回这一条，不进跨库竞争。
  //    只有 kind==='by-exact' 才短路；by-name/by-intent 仍走原路径，保持旧行为。
  try {
    const ck = await getCocktailKB();
    if (ck) {
      // 破例：句子里同时点了别的库的东西（「山在故事里喝过尼格罗尼吗」），
      // 或带电影/剧情/人物语境（「教父这部电影怎么样」），不短路，交回六库正常排序。
      // 2026-12-08：原来这里还 && 了 hasExactKbSubject，是逻辑倒置 ——
      // 「mai tai 怎么调比较好喝」整句扫窗时擦到「好」这类字都会让它返回 true，
      // 于是调酒短路被废弃，掉进六库竞争被山/焰尾压过去。
      // 能否决精确调酒命中的，只能是明确的跨域语境词，不是「句子里有没有实体」。
      const otherCtx = /电影|原著|小说|动画|漫画|剧情|故事里|背景|设定|联动|同人|这个角色|那个角色/u.test(q);
      const res = otherCtx ? null : ck.search(q, { limit: 2 });
      if (res && res.exact && res.kind === 'by-exact' && Array.isArray(res.results) && res.results.length === 1) {
        const d = res.results[0];
        const one = { kb: 'cocktail', kbLabel: '调酒', title: String(d.name || ''), body: formatCocktailHit(d), score: 96, exact: true };
        const byKb = { cocktail: 1 };
        return { hits: [one], best: one.score, top: one, picked: [one], byKb, query: q, exact: true };
      }
      // 0b) 调酒组合反查短路（2026-12-08）。
      //    「可乐和朗姆能调什么」在调酒库内部已经能算出 Cuba Libre（by-combo，配料交集），
      //    但放进六库竞争后，三角洲的「可乐」物名@70 和招式库的「伏特攻击」@70 会压过
      //    调酒条目的 66 分 —— 明明是在问酒，端上来的却是可乐道具和宝可梦招式。
      //    多配料组合问法是明确的调酒意图，直接给这两三条，不进跨库竞争。
      //    仍然尊重跨域语境（otherCtx），并且不覆盖 by-combo 以外的一切路径。
      if (!otherCtx && res && res.kind === 'by-combo' && Array.isArray(res.results) && res.results.length) {
        const comboHits = res.results.map((d) => ({
          kb: 'cocktail',
          kbLabel: '调酒',
          title: String(d.name || ''),
          body: formatCocktailHit(d),
          score: 92,
          combo: true,
        }));
        const byKb = { cocktail: comboHits.length };
        return { hits: comboHits, best: comboHits[0].score, top: comboHits[0], picked: comboHits, byKb, query: q, combo: true, entities: res.entities };
      }
    }
  } catch { /* 调酒库异常不影响原路径 */ }

  const multi = resolveMultiEntity(q);
  if (multi) {
    const byKb = {};
    for (const h of multi) byKb[h.kb] = (byKb[h.kb] || 0) + 1;
    return { hits: multi, best: multi[0].score, top: multi[0], picked: multi, byKb, query: q, multi: true };
  }

  // 并列提问：两个以上关键词分别查，各保一条，避免高分一方把另一方挤掉（2026-11-29）
  const co = splitCoKeywords(q);
  if (co) {
    const pickedCo = [];
    const seen = new Set();
    for (const key of co) {
      const sub = [];
      for (const def of KB_DEFS) {
        try { sub.push(...searchOne(def, key)); } catch { /* ignore */ }
      }
      sub.sort((a, b) => b.score - a.score);
      let took = 0;
      for (const h of sub) {
        if (took >= 2 || h.score < SCORE_FLOOR) break;
        const sig = h.kb + '|' + h.title;
        if (seen.has(sig)) continue;
        seen.add(sig);
        pickedCo.push({ ...h, coKey: key });
        took += 1;
      }
    }
    if (pickedCo.length) {
      const byKb = {};
      for (const h of pickedCo) byKb[h.kb] = (byKb[h.kb] || 0) + 1;
      return { hits: pickedCo, best: pickedCo[0].score, top: pickedCo[0], picked: pickedCo, byKb, query: q, co: true };
    }
  }

  for (const def of KB_DEFS) {
    try { hits.push(...searchOne(def, q)); } catch { /* 单库异常不影响其他库 */ }
  }

  try {
    const ck = await getCocktailKB();
    if (ck) {
      // ck.search 返回 {query, kind, intent, results:[...]}，不是数组（2026-11-18 踩过）。
      // kind 分档：by-name（点名字）最可信；by-intent（「有没有清爽的」）只有查询里真带酒类词才收，
      // 否则「你说话真没意思」也会擦到一杯叫「泥潭定制」的酒。
      const res = ck.search(q, { limit: 2 });
      const rs = (res && Array.isArray(res.results)) ? res.results : [];
      const byName = res && res.kind === 'by-name';
      const wineHint = /酒|喝|调|杯|配方|鸡尾|饮|基酒|清爽|烈|甜|苦|酸/.test(q);
      // 「你哥哥龙舌兰呢」会被调酒库按酒名收走（龙舌兰是酒），人物语境下跳过（2026-11-29）
      const personCtx = /干员|是谁|什么关系|哥哥|姐姐|弟弟|妹妹|档案|剧情|身世|父亲|母亲/.test(q);
      const baseScore = (byName && !personCtx) ? 74 : (wineHint && !personCtx ? 66 : 0);
      if (baseScore) {
        for (const d of rs) {
          hits.push({ kb: 'cocktail', kbLabel: '调酒', title: String(d.name || ''), body: formatCocktailHit(d), score: baseScore });
        }
      }
    }
  } catch { /* 调酒库异常忽略 */ }

  hits.sort((a, b) => b.score - a.score);
  // 2026-12-08：调酒高分命中时裁掉同批混进来的低分跨库条目。
  // 「蓝色泻湖调的时候基酒用什么呀」会同时拉进 Blue Lagoon@74 和 宝可梦·蓝色水壶@70 ——
  // 后者不但没用，还会诱导她答出「拿蓝色水壶装」这种幻觉。
  // 只在明确的调酒语境下裁；带剧情/角色语境的（「山在故事里喝过尼格罗尼吗」）不裁。
  let ranked = hits;
  const strongWine = hits.some((h) => h.kb === 'cocktail' && h.score >= 74);
  if (strongWine && /酒|喝|调|杯|配方|鸡尾|基酒|饮/.test(q)
      && !/电影|原著|小说|动画|漫画|剧情|故事里|背景|设定|联动|同人|这个角色|那个角色/.test(q)) {
    ranked = ranked.filter((h) => h.kb === 'cocktail' || h.score >= 80);
  }
  const best = ranked.length ? ranked[0].score : 0;
  const picked = ranked.filter((h) => h.score >= SCORE_FLOOR).slice(0, limit);
  const byKb = {};
  for (const h of picked) byKb[h.kb] = (byKb[h.kb] || 0) + 1;
  return { hits, best, top: picked[0] || null, picked, byKb, query: q };
}

/** 只查 SQLite 六个库的同步版（不含调酒）。给不能 await 的地方用。 */
export function searchSync(rawQuery, opts = {}) {
  const q = cleanQuery(rawQuery);
  const limit = Math.max(1, Math.min(3, Number(opts.limit) || 2));
  const hits = [];
  if (!q) return { hits, best: 0, top: null, picked: [], byKb: {}, query: q };
  const multi = resolveMultiEntity(q);
  if (multi) {
    const byKb = {};
    for (const h of multi) byKb[h.kb] = (byKb[h.kb] || 0) + 1;
    return { hits: multi, best: multi[0].score, top: multi[0], picked: multi, byKb, query: q, multi: true };
  }
  for (const def of KB_DEFS) {
    try { hits.push(...searchOne(def, q)); } catch { /* ignore */ }
  }
  hits.sort((a, b) => b.score - a.score);
  const best = hits.length ? hits[0].score : 0;
  const picked = hits.filter((h) => h.score >= SCORE_FLOOR).slice(0, limit);
  const byKb = {};
  for (const h of picked) byKb[h.kb] = (byKb[h.kb] || 0) + 1;
  return { hits, best, top: picked[0] || null, picked, byKb, query: q };
}

/**
 * 内存实体索引：各库 names 表里长度 ≥2 的名字 + 已核验别名。
 * 25224 条，首次调用建一次后常驻。
 * 用途只有一个：判断「这句话里有没有库里的专有名词」。
 * 2026-12-08：为什么不每条消息都跑 searchAll —— 实测单次 200~600ms，
 * 而 300 条真实入站里 43 条只靠「有疑问词」就触发查库，全是闲聊。
 */
let SUBJECT_INDEX = null;
let WINE_NAMES = null;

/** 索引与查询都做 NFKC —— names 表里「招式记录２２」是全角数字，用户打半角 22 也要能对上。 */
function nfkc(x) {
  return String(x || '').normalize('NFKC').toLowerCase().trim();
}

function subjectIndex() {
  if (SUBJECT_INDEX) return SUBJECT_INDEX;
  const idx = new Set();
  for (const def of KB_DEFS) {
    const db = getConn(def);
    if (!db) continue;
    try {
      const rows = db.prepare('SELECT name FROM names').all();
      for (const r of rows) {
        const n = nfkc(r.name);
        if (n && [...n].length >= 2) idx.add(n);
      }
    } catch { /* 单库异常不影响其他库 */ }
  }
  for (const map of Object.values(ENTITY_ALIASES)) {
    for (const [short, full] of Object.entries(map)) {
      const a = nfkc(short);
      const b = nfkc(full);
      if (a) idx.add(a);
      if (b) idx.add(b);
    }
  }
  SUBJECT_INDEX = idx;
  return idx;
}

/**
 * 调酒库的酒名集合：630 款规范英文名 + 95 条中文别名键。
 * 单独一张表，因为它不在 SQLite 的 names 表里 —— 12-08 实测
 * 「mai tai 怎么调」有疑问词却判不出实体，就是因为索引只扫了六个 SQLite。
 */
function wineNames() {
  if (WINE_NAMES) return WINE_NAMES;
  const set = new Set();
  try {
    const kb = JSON.parse(fs.readFileSync(COCKTAIL_KB_PATH, 'utf8'));
    for (const d of kb.drinks ?? []) {
      const n = nfkc(d.name);
      if (n) set.add(n);
    }
    // 2026-12-08：原来把 aliases.zh 的全部键都当酒名。那张表其实是
    // 「中文词 -> 英文词」的通用词典，239 个键里 66 个是配料/器皿/工艺/风味
    // （好喝、加冰、可乐、咖啡、柠檬、低度、配方、推荐…）。
    // 全灌进酒名集合后，「来杯好喝的」「喝点咖啡」都会被 hasWineName 判成点了酒。
    // 这里只收「值能对上库内某款规范酒名」的键 —— 那才是真酒名别名。
    // 数据文件不动：cocktail-kb.js 的 expand() 仍然要读整张表做检索。
    const drinkNames = new Set((kb.drinks ?? []).map((x) => nfkc(x.name)));
    for (const [zh, ens] of Object.entries(kb.aliases?.zh ?? {})) {
      const vals = Array.isArray(ens) ? ens : [ens];
      const isWineAlias = vals.some((v) => drinkNames.has(nfkc(v)));
      if (!isWineAlias) continue;
      const n = nfkc(zh);
      if (n) set.add(n);
    }
  } catch { /* 调酒库读不到就空转 */ }
  WINE_NAMES = set;
  return set;
}

/** 这句话里有没有点出具体酒名（任意长度，含单字别名如「苦」不算，要求 ≥2 字）。 */
export function hasWineName(text) {
  const s = nfkc(text);
  if (!s) return false;
  const set = wineNames();
  // 拉丁：单酒名常是多词（mai tai / gin fizz / long island iced tea），
  // 必须按「连续 1~5 个词」的滑动窗口试，只查单个词会漏掉全部多词酒名。
  const words = s.match(/[a-z0-9][a-z0-9._-]*/g) || [];
  for (let len = 1; len <= Math.min(5, words.length); len += 1) {
    for (let i = 0; i + len <= words.length; i += 1) {
      const seg = words.slice(i, i + len).join(' ');
      if (seg.length >= 2 && set.has(seg)) return true;
    }
  }
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
  if (cjk.length >= 2) {
    for (let len = Math.min(8, cjk.length); len >= 2; len -= 1) {
      for (let i = 0; i + len <= cjk.length; i += 1) {
        if (set.has(cjk.slice(i, i + len))) return true;
      }
    }
  }
  return false;
}

/**
 * 这句话里有没有已知的库实体？只做整词命中，不做子串探测。
 * 中文按最长 6 字向下滑窗查索引；拉丁词按整词查。
 */
export function hasExactKbSubject(text) {
  // 两边必须都 NFKC。索引里存的是 nfkc(name)（全角「２２」已折成「22」），
  // 查询侧不改就会永远对不上 —— 12-08「招式记录２２用不用留着」就是这么漏的。
  const s = nfkc(text);
  if (!s) return false;
  const idx = subjectIndex();
  // 纯拉丁词单独查（M4 / AKM 这类）
  for (const w of s.match(/[a-z0-9][a-z0-9._-]*/g) || []) {
    if (w.length >= 2 && idx.has(w)) return true;
  }
  // 中英混排的实体名（「招式记录22」「3-Mile Long Island Iced Tea」）必须先拼成
  // 一个紧凑串再滑窗。只按 \u4e00-\u9fff 提取会把数字和字母切掉，
  // 「招式记录22」就退化成「招式记录」，永远对不上库里的完整名。2026-12-08 实测漏过。
  const tight = s.replace(/[^\p{L}\p{N}]/gu, '');
  if (tight.length >= 2) {
    for (let len = Math.min(10, tight.length); len >= 2; len -= 1) {
      for (let i = 0; i + len <= tight.length; i += 1) {
        if (idx.has(tight.slice(i, i + len))) return true;
      }
    }
  }
  return false;
}

/** 强信号：几乎肯定是库里的东西，直接查，不用先确认。 */
const STRONG_KB_RE = /干员|档案|剧情|技能|材料|模组|配方|调酒|威士忌|伏特加|朗姆|金酒|龙舌兰|白兰地|鸡尾酒|枪|子弹|弹药|口径|配件|瞄具|护甲|防弹|头盔|曼德尔|三角洲|终末地|帝江|塔卫二|协议源石|宝可梦|进化|属性克制|乐队|咒术|术式|领域展开|射速|后坐力|射程|后坐/;

/** 弱信号：像在问一个具体东西，值得查一次看看有没有。 */
const KB_HINT_RE = /调一?[杯个]|能调|做法|怎么(?:做|弄)|干员|卫戍|盟约|自走棋|假想敌|奖杯|档案|剧情|技能|精二|材料|模组|酒|鸡尾酒|配方|调酒|威士忌|伏特加|朗姆|金酒|龙舌兰|白兰地|枪|步枪|冲锋枪|狙击|霰弹|手枪|机枪|子弹|弹药|口径|配件|瞄具|枪管|握把|护木|护甲|防弹|头盔|胸挂|背包|耐久|防护|曼德尔|收藏品|三角洲|终末地|帝江|塔卫二|侵蚀|协议源石|源石|种族|宝可梦|进化|属性克制|乐队|咒术|术式|领域展开|几级|几星|射速|后坐力|伤害|射程/;
const QUESTION_HINT_RE = /多少|几个|哪|什么|怎么|谁|干嘛|干啥|吗|\?|？|介绍|说说|讲讲|查|找|有没有/;

export function isStrongKbIntent(text) {
  return STRONG_KB_RE.test(String(text || ''));
}

export function looksLikeKbQuestion(text) {
  const s = String(text || '');
  if (!s) return false;
  // 顺序很重要：这三道闸必须在 KB_HINT 之前。
  // 「这杯酒调得挺好喝的 是你自己想的配方吗」含「酒」会先命中 KB_HINT，
  // 闸放后面等于没放 —— 12-08 复测就是这么漏的。
  // 长度分两档（2026-12-08 第二轮）：
  // ≤48 字：短句正常判。
  // 49~80 字：允许，但必须末尾带明确设问结构（吗/呢/？/多少/什么/怎么/哪/是不是…），
  //   否则就是 G1 那种「我就想问问你们知不知道那个很长很长名字的干员到底叫什么来着
  //   就是那个特别帅的红头发的仇白技能是什么啊」式的堆叠，不该查。
  // >80 字：新手带前置说明也超不了这么多，直接不查。
  const L = [...s].length;
  if (L > 80) return false;
  const tail = s.replace(/[。！!…\s]+$/u, '').slice(-16);
  const hasAskTail = /(吗|呢|么|多少|什么|怎么|怎样|哪|谁|几点|多久|是不是|有没有|能不能|要不要|用不用)\s*$/u.test(tail) || /[？?]/u.test(s);
  if (L > 48 && !hasAskTail) return false;
  // 2026-12-08：这道闸本来是为了拦「这杯酒调得挺好喝的 是你自己想的配方吗」
  // 那种纯评价句。但它连「内格罗尼好喝吗」也拦了 —— 句子里真点了酒名，
  // 那就是在问那款酒，不是在自己夸。所以豁免条件再补一条：句中有具体酒名就不拦。
  // 「这杯酒调得挺好喝的」里「酒」不是酒名（wineNames 只收真酒名），仍然会被拦。
  if (/(挺好喝|真好喝|好喝|难喝|好烈|太烈|好苦|太甜|太酸|刺鼻)/u.test(s)
      && !hasWineName(s)
      && !/(哪|什么|怎么调|配方是|配方多少|用料|做法|多少度)/u.test(s)) return false;
  // 找东西、找位置，不是在问那东西是什么：「螺丝起子放哪了」「吧台那两瓶糖浆放哪了」
  if (/(放哪了|放哪儿|在哪儿|找不着|找不到|有没有看到|没看见|收哪了)/u.test(s)) return false;
  if (KB_HINT_RE.test(s)) return true;
  // 2026-12-08：旧实现是「有疑问词就查库」。299 条真实入站里 45 条判要查、其中 43 条只靠疑问词，
  // 于是「沐小妹怎么这么好看」「你要什么手感」都去查库，13 条真把无关条目塞进了 prompt。
  // 现在疑问词只是一半条件，另一半必须是「这句话里真的点了库里的东西」。
  const hasEnt = hasExactKbSubject(s) || hasWineName(s);
  if (!hasEnt) return false;
  if (QUESTION_HINT_RE.test(s)) return true;
  // 点单句式：没有疑问词也不是求知，但是明确在要这一杯。
  // 「来杯自由古巴喝喝」12-08 复测漏在这里 —— 酒名认得，句式没认。
  if (hasWineName(s) && /(来一?[杯个]|来[一]?杯|调一?[杯个]|点一?[杯个]|要一?[杯个]|给我调|帮我调|想喝|喝点|喝喝)/u.test(s)) return true;
  // 正反疑问「A不A」（用不用/要不要/留不留/值不值/该不该/合不合适/能不能/有没有）。
  // 这类不带问号也不是求知句式，但在群里就是提问。前提仍是句子里真有库实体（上面已判）。
  if (/(?:用不用|要不要|留不留|值不值|该不该|合不合适|能不能|会不会|有没有|算不算|行不行|对不对|好不好)/u.test(s)) return true;
  // 陈述式求知：群里更常见的问法是「X 都没印象呢」「X 我好像没听过」「X 是谁来着」，
  // 一个疑问词都不带，但明确在求信息。必须同时满足「短句 + 求知句式 + 明确实体」。
  const unsure = /^(.+?)(?:我(?:好像)?(?:没听过|没印象|没听说过)|(?:都)?没印象|(?:我)?听过没有|(?:是|又是)谁来着|是什么(?:东西|玩意)?|是谁)[呢啊呀哦嘛？?。！!\s]*$/u.exec(s.trim());
  return Boolean(unsure && hasEnt);
}

/**
 * 把检索结果压成给模型看的一段。
 * Amadeus 的做法：给「她知道的事实」，不给她原文段落让她复述。
 */
export function formatKbBlock(picked, opts = {}) {
  if (!Array.isArray(picked) || !picked.length) return '';
  const maxPer = Math.max(80, Math.min(600, Number(opts.maxPer) || Number((picked[0] || {}).perCap) || 320));
  const lines = picked.map((h) => {
    const title = String(h.title || h.kbLabel || '');
    // 2026-11-23：模组/密录/档案这类是游戏文本。原文整段喂给她，她会照着念出来
    // （实测：被问「水蓝色黎明怎么调」，她答「那是我以前那柄镰刀的涂装」）。
    // 只告诉她「有这段东西、你自己知道」，原文不进 prompt。
    if (/^(模组|密录)\s*·/.test(title)) {
      return '· ' + title + '：（这段你自己心里清楚。要提就用自己的话说，别念原文，也别提「模组」「档案」这类词。）';
    }
    const body = String(h.body || '').replace(/\s+/g, ' ').slice(0, maxPer);
    return '· ' + title + '：' + body;
  });
  return '【搜到的资料】\n' + lines.join('\n') + '\n（照你自己的话说，别照抄，也别整段念。）';
}

export { KB_DEFS, getCocktailKB };
