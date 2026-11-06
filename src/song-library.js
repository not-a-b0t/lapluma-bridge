// 语音库里的「成曲」：命名规范、分类、扫描、查找与入库。
//
// 为什么单独一层：
//   以前「能唱的歌」是写死在人格卡 / 提示词里的，训练出一首新歌就要手动改文案，
//   而且改漏了就会出现「语音库里有这首歌、歌单里没有」的漂移。现在把**语音库目录**
//   当作唯一事实来源：按规范名扫一遍目录就知道有哪些成品，发布脚本（scripts/publish-song.mjs）
//   也只需要把文件按同一个规范名放进目录，歌单下一次拼提示词时自然就有了。
//
// 规范名（分类 = 文件名前缀，和压缩包里的 `(纯音乐)` 标注一一对应）：
//   翻唱   `羽毛笔-翻唱-<歌名>.<音频扩展名>`  —— 羽毛笔唱的全曲
//   纯音乐 `纯音乐-<歌名>.<音频扩展名>`        —— 不唱、直接放的纯音乐
//   原曲   `原曲-<歌名>.<音频扩展名>`          —— 只作参考，不进「能唱的歌」
//   历史翻唱 `羽毛笔-RVC-<歌名>.<音频扩展名>` 仍认 —— 老语音库里还有一批这种成品，
//   不能因为改名就让它们从歌单里消失；同名时优先规范名。
//
// 压缩包里的命名 `光州小曲(纯音乐).mp3` 也认：末尾的 `(纯音乐)` / `(翻唱)` 当作分类标注，
// 歌名取括号前的部分；`(原曲)` 同样只作参考、不进歌单。
//
// 歌手（可选）：语音库目录里的 `歌曲信息.json` 记录每首歌的歌手，发布脚本
// `--singer` 会写进去；没有记录时歌单只显示歌名，不影响点歌。
//
// 本文件保持纯工具（无 config 单例、无网络），桥接与 CLI 共用同一套规则。
import fs from 'node:fs';
import path from 'node:path';
import { isAudioFile } from './voice-core.js';

/** 成品的规范前缀（翻唱）。 */
export const SONG_PREFIX = '羽毛笔-翻唱-';

/** 历史成品前缀（RVC 时代），只读兼容，不再作为新文件名。 */
export const LEGACY_SONG_PREFIXES = ['羽毛笔-RVC-'];

/** 纯音乐前缀：不唱、直接放。 */
export const INSTRUMENTAL_PREFIX = '纯音乐-';

/** 原曲前缀：只作参考，不进歌单（点歌只放羽毛笔的成品）。 */
export const ORIGINAL_PREFIX = '原曲-';

/** 歌单里展示、可点播的分类（顺序即歌单展示顺序）。 */
export const SONG_CATEGORIES = ['翻唱', '纯音乐'];

/** 分类的规范前缀与别名（用户可能说「伴奏」「纯音」）。 */
const CATEGORY_SPECS = {
  翻唱: { prefix: SONG_PREFIX, aliases: ['翻唱', 'cover', '翻唱曲'] },
  纯音乐: { prefix: INSTRUMENTAL_PREFIX, aliases: ['纯音乐', '纯音', 'instrumental', '伴奏'] }
};

const CATEGORY_ORDER = new Map(SONG_CATEGORIES.map((name, index) => [name, index]));

/** 分类别名 → 规范分类名（大小写不敏感，只用于用户输入 / 文件名标注）。 */
const CATEGORY_ALIASES = new Map();
for (const [category, spec] of Object.entries(CATEGORY_SPECS)) {
  for (const alias of spec.aliases) CATEGORY_ALIASES.set(alias.toLowerCase(), category);
}

/** 能放进歌单、也能被桥接当整首成品播放的扩展名（按优先级排列，mp3 最通用）。 */
export const SONG_EXTS = ['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.wma'];

/** 侧车元数据：歌手（可选）。放在语音库目录里，不是音频，扫描时自动忽略。 */
export const SONG_META_FILE = '歌曲信息.json';

/** 歌名长度上限：Windows 路径 + QQ 文件名都留足余量。 */
const MAX_TITLE_CHARS = 80;

/** 歌手名长度上限（只用于展示，过长会污染提示词）。 */
const MAX_SINGER_CHARS = 40;

/**
 * 规范化音频扩展名：`mp3` / `.MP3` 都接受，未知格式直接报错。
 * 不在这里转码 —— 训练脚本输出什么格式就发布什么格式，交给网关自己转 SILK。
 */
export function normalizeSongExt(ext) {
  const raw = String(ext ?? '').trim().toLowerCase();
  const withDot = raw.startsWith('.') ? raw : `.${raw}`;
  if (!raw) return '.mp3';
  if (!SONG_EXTS.includes(withDot)) {
    throw new Error(`成曲只接受常见音频格式（${SONG_EXTS.join(' / ')}），收到「${ext}」`);
  }
  return withDot;
}

/** 分类前缀：`翻唱` → `羽毛笔-翻唱-`，`纯音乐` → `纯音乐-`。 */
export function categoryPrefix(category) {
  return CATEGORY_SPECS[normalizeSongCategory(category)].prefix;
}

/** 只解析分类，不识别的输入返回 null（用于文件名标注 / 用户输入的宽松判断）。 */
export function parseSongCategory(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return CATEGORY_ALIASES.get(text) ?? null;
}

/** 规范化分类；不认识的分类直接报错（写入文件名前必须校验）。 */
export function normalizeSongCategory(value) {
  const category = parseSongCategory(value);
  if (!category) {
    throw new Error(`不认识的歌曲分类「${value}」（只支持 ${SONG_CATEGORIES.join(' / ')}）`);
  }
  return category;
}

/**
 * 规范化歌名：去掉路径分隔符 / 控制字符 / Windows 保留字符，合并空白，剥掉重复前缀。
 * 结果可直接拼进文件名，不会造成目录穿越。
 */
export function normalizeSongTitle(title) {
  let text = String(title ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 用户可能把完整文件名当歌名传进来（`羽毛笔-翻唱-晴天` / `纯音乐-光州小曲`），剥掉已知前缀
  for (const prefix of [SONG_PREFIX, ...LEGACY_SONG_PREFIXES, INSTRUMENTAL_PREFIX, ORIGINAL_PREFIX]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length).trim();
  }
  // 压缩包风格 `光州小曲(纯音乐)`：只剥掉分类标注，保留括号副标题
  text = text.replace(/[（(]\s*(?:纯音乐|纯音|翻唱|原曲)\s*[）)]\s*$/u, '').trim();
  text = text.replace(/^[.\s\-–—_]+/, '').replace(/[.\s]+$/, '');
  if (!text) throw new Error('歌名不能为空（不能只包含路径分隔符 / 控制字符）');
  if (text === '.' || text === '..') throw new Error('歌名不合法');
  if (text.length > MAX_TITLE_CHARS) throw new Error(`歌名太长（${text.length} 字，最多 ${MAX_TITLE_CHARS}）`);
  return text;
}

/** 规范文件名：`<分类前缀><歌名><扩展名>`，默认翻唱 + mp3。 */
export function songFileName(title, ext = '.mp3', category = '翻唱') {
  return `${categoryPrefix(category)}${normalizeSongTitle(title)}${normalizeSongExt(ext)}`;
}

/**
 * 解析成曲文件名（含分类），不是成曲命名返回 null。
 * 返回 { title, category, legacy, zipStyle }：
 *   - legacy   = 历史 `羽毛笔-RVC-` 前缀
 *   - zipStyle = 压缩包风格 `<歌名>(纯音乐).mp3`（分类标注在末尾）
 * 原曲 / 台词 / 试听片段 / 非音频一律返回 null —— 它们不进「能唱的歌」。
 */
export function parseSongFileName(fileName) {
  const base = path.basename(String(fileName ?? ''));
  const ext = path.extname(base).toLowerCase();
  if (!SONG_EXTS.includes(ext)) return null;
  const stem = base.slice(0, -ext.length);

  // 前缀式：羽毛笔-翻唱- / 羽毛笔-RVC- / 纯音乐-
  for (const [category, spec] of Object.entries(CATEGORY_SPECS)) {
    const prefixes = category === '翻唱' ? [spec.prefix, ...LEGACY_SONG_PREFIXES] : [spec.prefix];
    for (const prefix of prefixes) {
      if (!stem.startsWith(prefix)) continue;
      const title = stem.slice(prefix.length).trim();
      if (!title) continue;
      return {
        title,
        category,
        legacy: prefix !== spec.prefix,
        zipStyle: false
      };
    }
  }

  // 歌手 - 歌名：`郑智化 - 水手.mp3`、`林俊杰 - 修炼爱情.mp3`。
  // 训练曲库统一用这个格式，成曲沿用后也能直接按歌手分组。
  const singerSplit = /^(.{1,24}?)\s*[-–—]\s+(.+)$/u.exec(stem);
  if (singerSplit) {
    const singer = singerSplit[1].trim();
    const title = singerSplit[2].trim();
    if (singer && title && !/^\d+$/.test(singer)) {
      return { title, singer, category: '翻唱', legacy: false, zipStyle: false };
    }
  }

  // 压缩包风格：<歌名>(纯音乐) / <歌名>（翻唱）
  const suffix = stem.match(/^(.*?)[（(]\s*([^（）()]+?)\s*[）)]$/u);
  if (suffix) {
    const category = parseSongCategory(suffix[2]);
    const title = suffix[1].trim();
    if (category && title) return { title, category, legacy: false, zipStyle: true };
  }
  return null;
}

/**
 * 从文件名里认出成曲歌名；不是成曲命名（原曲 / 台词 / 试听片段 / 非音频）返回 null。
 * 大小写不敏感（扩展名），前缀必须完整匹配，避免把 `羽毛笔-01-任命助理.mp3` 当成歌。
 */
export function songTitleFromFile(fileName) {
  return parseSongFileName(fileName)?.title ?? null;
}

/** 从文件名里认出分类；不是成曲命名返回 null。 */
export function songCategoryFromFile(fileName) {
  return parseSongFileName(fileName)?.category ?? null;
}

/**
 * 训练产物的默认歌名：`羽毛笔-翻唱-晴天.mp3` / `羽毛笔-RVC-晴天.mp3` / `羽毛笔-晴天.mp3`
 * 都会得到「晴天」。显式传入 `--title` 时以传入值为准。
 */
export function inferSongTitle(fileName) {
  const base = path.basename(String(fileName ?? ''));
  const known = parseSongFileName(base);
  if (known) return known.title;
  const ext = path.extname(base).toLowerCase();
  let stem = (SONG_EXTS.includes(ext) ? base.slice(0, -ext.length) : base).trim();
  if (stem.startsWith('羽毛笔-')) stem = stem.slice('羽毛笔-'.length);
  // 训练脚本常见中间产物后缀：晴天_conv.wav / 晴天-cover.mp3 / 晴天_rvc.wav
  stem = stem.replace(/[-_](?:conv|cover|rvc)$/i, '').trim();
  return stem;
}

function normalizeSinger(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SINGER_CHARS);
}

/**
 * 读语音库的侧车元数据（`歌曲信息.json`）：{ [歌名]: { category, singer } }。
 * 文件不存在 / 损坏 / 字段不合法时返回空表 —— 元数据只是增强，不能拖垮歌单。
 */
export function readSongMeta(dir) {
  const root = path.resolve(String(dir ?? '.'));
  let raw;
  try {
    let text = fs.readFileSync(path.join(root, SONG_META_FILE), 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  const songs = raw && typeof raw === 'object' && raw.songs && typeof raw.songs === 'object' ? raw.songs : raw;
  if (!songs || typeof songs !== 'object' || Array.isArray(songs)) return {};
  const out = {};
  for (const [title, info] of Object.entries(songs)) {
    if (!title || !info || typeof info !== 'object' || Array.isArray(info)) continue;
    const singer = normalizeSinger(info.singer);
    const category = parseSongCategory(info.category);
    const style = String(info.style ?? '').trim();
    if (!singer && !category && !style) continue;
    out[title] = { singer, category, style };
  }
  return out;
}

/**
 * 更新一首歌的侧车元数据（只改传入的字段，保留其它歌）。原子写入，避免桥接读到半个文件。
 * `singer` / `category` 传空字符串表示删除该字段；两个字段都空时删掉这条记录。
 */
export function writeSongMeta(dir, title, { singer, category } = {}) {
  const root = path.resolve(String(dir ?? '.'));
  const key = normalizeSongTitle(title);
  const current = readSongMeta(root);
  const next = { ...current };
  const entry = { ...(next[key] || {}) };
  if (singer !== undefined) {
    const value = normalizeSinger(singer);
    if (value) entry.singer = value;
    else delete entry.singer;
  }
  if (category !== undefined) {
    const value = parseSongCategory(category);
    if (value) entry.category = value;
    else delete entry.category;
  }
  if (entry.singer || entry.category) next[key] = entry;
  else delete next[key];

  fs.mkdirSync(root, { recursive: true });
  const target = path.join(root, SONG_META_FILE);
  const tmp = path.join(root, `.${SONG_META_FILE}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, songs: next }, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error(`写入歌曲信息失败：${error?.message ?? error}`);
  }
  return next[key] || null;
}

/**
 * 扫语音库（只扫顶层，`tts/` 等子目录里的临时合成不算歌单）。
 * 返回 [{ title, category, singer, fileName, path, bytes, mtimeMs, legacy, zipStyle }]：
 *   按分类顺序、再按歌名排序；同名同分类去重（规范名优先、mp3 优先、再取更新）。
 * 目录不存在时返回空数组（语音库还没建）。
 */
export function listLibrarySongs(dir) {
  const root = path.resolve(String(dir ?? '.'));
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const meta = readSongMeta(root);
  const chosen = new Map();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const parsed = parseSongFileName(entry.name);
    if (!parsed) continue;
    const full = path.join(root, entry.name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    const canonical = !parsed.legacy && !parsed.zipStyle;
    const ext = path.extname(entry.name).toLowerCase();
    const rank = (canonical ? 0 : 10) + (ext === '.mp3' ? 0 : 1);
    const candidate = {
      title: parsed.title,
      category: parsed.category,
      singer: meta[parsed.title]?.singer || '',
    style: meta[parsed.title]?.style || '',
      fileName: entry.name,
      path: full,
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
      legacy: parsed.legacy,
      zipStyle: parsed.zipStyle,
      rank
    };
    const key = `${parsed.category}\u0000${parsed.title}`;
    const prev = chosen.get(key);
    const better = !prev
      || rank < prev.rank
      || (rank === prev.rank && (stat.mtimeMs > prev.mtimeMs
        || (stat.mtimeMs === prev.mtimeMs && entry.name.localeCompare(prev.fileName) < 0)));
    if (better) chosen.set(key, candidate);
  }
  return [...chosen.values()]
    .map(({ rank, ...song }) => song)
    .sort((a, b) => (CATEGORY_ORDER.get(a.category) ?? 99) - (CATEGORY_ORDER.get(b.category) ?? 99)
      || a.title.localeCompare(b.title, 'zh-Hans-CN'));
}

/** 歌名列表（去重；提示词里的【能唱的歌】用 listLibrarySongs 分组展示）。 */
export function listLibrarySongTitles(dir) {
  const seen = new Set();
  const titles = [];
  for (const song of listLibrarySongs(dir)) {
    if (seen.has(song.title)) continue;
    seen.add(song.title);
    titles.push(song.title);
  }
  return titles;
}

/** 按分类分组：[{ category, songs: [...] }]，顺序固定为 SONG_CATEGORIES。 */
export function groupLibrarySongs(songs) {
  const list = Array.isArray(songs) ? songs : [];
  return SONG_CATEGORIES
    .map((category) => ({ category, songs: list.filter((song) => song.category === category) }))
    .filter((group) => group.songs.length > 0);
}

/**
 * 歌单条目（分类优先 + 例曲）：报歌单时的唯一格式来源，桥接直答与提示词注入共用。
 * 返回 [{ category, count, titles, examples, more }]：
 *   titles   该类全部歌名（点歌时按名字匹配）
 *   examples 前 `examples` 条（先报类型和数量，再给几首例子，不刷屏）
 *   more     没列出来的数量
 * 顺序固定为 SONG_CATEGORIES（翻唱 → 纯音乐），不按歌手/风格拆 —— 用户要的是
 * 「有哪些类型、每类几首、随手给几首例子」，按歌手分组只会变成一串人名。
 */
export function songMenuGroups(songs, { examples = 6 } = {}) {
  const limit = Math.max(1, Math.floor(Number(examples) || 6));
  return groupLibrarySongs(songs).map((group) => {
    const titles = group.songs.map((song) => song.title);
    return {
      category: group.category,
      count: titles.length,
      titles,
      examples: titles.slice(0, limit),
      more: Math.max(0, titles.length - limit)
    };
  });
}

/** 歌单一行文本：`【翻唱】18 首：晴天、兰亭序、…（还有 12 首）`。 */
export function formatSongMenu(songs, { examples = 6 } = {}) {
  return songMenuGroups(songs, { examples })
    .map((group) => {
      const tail = group.more ? `…（还有 ${group.more} 首）` : '';
      return `【${group.category}】${group.count} 首：${group.examples.join('、')}${tail}`;
    })
    .join('\n');
}

  /**
   * 按歌手分组（歌单展示用）：有歌手的按歌手归类，没有的归到「其他」。
   * 返回 [{ singer, songs }]，按歌曲数量降序。
   */
  export function groupLibraryBySinger(songs) {
    const list = Array.isArray(songs) ? songs : [];
    const map = new Map();
    for (const song of list) {
      const singer = String(song?.singer || '').trim() || '其他';
      if (!map.has(singer)) map.set(singer, []);
      map.get(singer).push(song);
    }
    return [...map.entries()]
      .map(([singer, items]) => ({ singer, songs: items }))
      .sort((a, b) => b.songs.length - a.songs.length);
  }

/**
 * 按风格分组（歌单展示用）：华语流行 / 欧美流行 / 二次元游戏 / 梗曲网络 / DJ改编 / 未分类。
 * order 传入期望的展示顺序，没出现的风格自动跳过。
 */
export function groupLibraryByStyle(songs, order = []) {
  const list = Array.isArray(songs) ? songs : [];
  const map = new Map();
  for (const song of list) {
    const style = String(song?.style || '').trim() || '未分类';
    if (!map.has(style)) map.set(style, []);
    map.get(style).push(song);
  }
  const keys = order && order.length ? order.filter((k) => map.has(k)).concat([...map.keys()].filter((k) => !order.includes(k))) : [...map.keys()];
  return keys.map((style) => ({ style, songs: map.get(style) }));
}

function looseText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s\u3000\-_·'"“”‘’()（）[\]【】,，.。/\\]+/g, '');
}

function isRandomQuery(text) {
  const want = String(text ?? '').trim();
  if (!want) return false;
  // 「你最拿手的」「随便来一首」「来首你喜欢的」都算随机点歌，不要回固定提示。
  if (/最拿手|拿手|随便|随意|随你|你喜欢|你会唱|想唱什么|来一?段/u.test(want)) return true;
  return /^(?:随机|随便|随意|全随机|随你|任意)(?:播放|播放一首|点|来|放|唱)?(?:一)?(?:首|个|首吧)?$/u.test(want)
    || /^(?:来|点|放|唱)(?:一)?首(?:歌|吧)?$/u.test(want);
}

/** 用户说「纯音乐」「随机翻唱」「唱一首翻唱」时取出分类；不是分类查询返回 null。 */
function categoryFromQuery(text) {
  const want = String(text ?? '').trim();
  if (!want) return null;
  const match = want.match(/^(?:随机|随便|随意|全随机|随你|任意)?\s*(?:播放|点|来|放|唱)?\s*(?:一)?(?:首|个)?\s*[:：]?\s*([^\s:：]+)$/u);
  return match ? parseSongCategory(match[1]) : null;
}

function preferCover(a, b) {
  const rank = (song) => (song.category === '翻唱' ? 0 : 1);
  return rank(a) - rank(b);
}

/**
 * 在语音库里找一首歌：
 *   - `随机` / `来一首` → 全部可点播分类里随机
 *   - `纯音乐` / `随机:翻唱` → 在该分类里随机
 *   - 歌手名（有 `歌曲信息.json` 记录时）→ 该歌手的歌里随机
 *   - 歌名：精确 → 忽略大小写 → 忽略空格/标点 → 问句里包含歌名
 * 返回实际文件条目（不能靠「歌名反推文件名」，否则历史前缀 / 非 mp3 会找不到）。
 *
 * @param {string} dir 语音库目录
 * @param {string} query 歌名 / 分类 / 歌手 / 随机
 * @param {{random?: () => number}} [options] random 便于测试注入
 */
export function findLibrarySong(dir, query, { random = Math.random } = {}) {
  let want = String(query ?? '').trim();
  if (!want) return null;
  want = want.replace(/^(?:sing|tts)[:：]\s*/i, '').replace(/[|｜][\s\S]*$/, '').trim();
  if (!want) return null;
  const songs = listLibrarySongs(dir);
  if (!songs.length) return null;

  const pickRandom = (list) => {
    if (!list.length) return null;
    const index = Math.floor(Math.max(0, Math.min(0.999999, random())) * list.length);
    return list[index];
  };

  const randomLike = isRandomQuery(want);
  const category = categoryFromQuery(want);
  if (category) {
    return pickRandom(songs.filter((song) => song.category === category));
  }
    if (randomLike) {
      // 用户没说「纯音乐」时只从翻唱里随机：纯音乐是伴奏，贸然播出去很像放错歌。
      const covers = songs.filter((song) => song.category !== '纯音乐');
      return pickRandom([...(covers.length ? covers : songs)].sort(preferCover));
    }

  // 歌手：只有侧车元数据里记录了歌手才认。支持「周杰伦」「唱周杰伦的」「周杰伦的歌」。
  const singerQueries = [want];
  const strippedSinger = want
    .replace(/^(?:唱|来|放|点)\s*(?:一)?\s*(?:首)?\s*/u, '')
    .replace(/\s*(?:的)?\s*歌?\s*(?:吧)?$/u, '')
    .trim();
  if (strippedSinger && strippedSinger !== want) singerQueries.push(strippedSinger);
  for (const singerQuery of singerQueries) {
    const wantSinger = looseText(singerQuery);
    if (!wantSinger) continue;
    const bySinger = songs.filter((song) => song.singer && looseText(song.singer) === wantSinger);
    if (bySinger.length) return pickRandom(bySinger.sort(preferCover));
  }

  const lower = want.toLowerCase();
  const exact = songs.filter((song) => song.title.toLowerCase() === lower).sort(preferCover)[0];
  if (exact) return exact;

  const wantLoose = looseText(want);
  if (!wantLoose) return null;
  const looseExact = songs.filter((song) => looseText(song.title) === wantLoose).sort(preferCover)[0];
  if (looseExact) return looseExact;

  // 「唱一下晴天」：问句里带着歌名。取最长的命中标题，避免短标题误命中。
  const contained = songs
    .filter((song) => looseText(song.title) && wantLoose.includes(looseText(song.title)))
    .sort((a, b) => b.title.length - a.title.length || preferCover(a, b))[0];
  if (contained) return contained;

  // 反过来：歌名里包含查询串（少打几个字），取最短的，避免「晴」命中太多奇怪结果。
  const partial = songs
    .filter((song) => looseText(song.title).includes(wantLoose))
    .sort((a, b) => a.title.length - b.title.length || preferCover(a, b))[0];
  return partial ?? null;
}

/**
 * 把训练成品按规范名放进语音库（原子写入：先写临时文件再改名，避免桥接扫到半个文件）。
 *
 * @param {string} src 成品音频路径（任意文件名，可以是训练目录里的临时输出）
 * @param {object} opts
 *   dir       语音库目录（`socialV2.voice.dir` 解析后的绝对路径）
 *   title     歌名；不传时从文件名推断
 *   category  分类（翻唱 / 纯音乐）；不传时从文件名推断，再不行按翻唱
 *   singer    歌手（可选，写进 `歌曲信息.json`）
 *   overwrite 同名时覆盖（默认 true —— 重训同一首歌就应该替换旧成品）；false 时加 `-2` 后缀
 * 返回 { title, category, singer, fileName, path, bytes, replaced, unchanged }
 */
export function installLibrarySong(src, { dir, title = null, category = null, singer, overwrite = true } = {}) {
  if (!dir) throw new Error('缺少语音库目录');
  const source = path.resolve(String(src ?? ''));
  let stat;
  try {
    stat = fs.statSync(source);
  } catch {
    throw new Error(`找不到要发布的成曲：${source}`);
  }
  if (!stat.isFile()) throw new Error(`不是文件：${source}`);
  if (stat.size === 0) throw new Error(`成曲是空文件：${source}`);
  if (!isAudioFile(source)) {
    throw new Error(`成曲必须是常见音频文件（${SONG_EXTS.join(' / ')}）：${path.basename(source)}`);
  }

  const targetDir = path.resolve(String(dir));
  const ext = path.extname(source).toLowerCase();
  const parsedSource = parseSongFileName(path.basename(source));
  const songCategory = category == null || category === ''
    ? (parsedSource?.category ?? '翻唱')
    : normalizeSongCategory(category);
  const songTitle = normalizeSongTitle(title ?? parsedSource?.title ?? inferSongTitle(path.basename(source)));
  const target = path.join(targetDir, songFileName(songTitle, ext, songCategory));
  const singerValue = singer === undefined ? undefined : normalizeSinger(singer);

  // 已经就是库里的这个文件：什么都不用做（避免自己复制自己）
  if (path.resolve(target) === source) {
    if (singerValue !== undefined || category != null) {
      writeSongMeta(targetDir, songTitle, { singer: singerValue, category: songCategory });
    }
    const meta = readSongMeta(targetDir)[songTitle];
    return {
      title: songTitle,
      category: songCategory,
      singer: meta?.singer || '',
      fileName: path.basename(target),
      path: target,
      bytes: stat.size,
      replaced: false,
      unchanged: true
    };
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const existed = fs.existsSync(target);
  let dest = target;
  if (existed && !overwrite) {
    const stem = target.slice(0, -ext.length);
    let n = 2;
    while (fs.existsSync(`${stem}-${n}${ext}`)) n += 1;
    if (n > 99) throw new Error('同名文件太多，先清理语音库再发布');
    dest = `${stem}-${n}${ext}`;
  }

  const tmp = path.join(targetDir, `.publish-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  try {
    fs.copyFileSync(source, tmp);
    fs.renameSync(tmp, dest);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error(`写入语音库失败：${error?.message ?? error}`);
  }
  if (singerValue !== undefined || category != null) {
    writeSongMeta(targetDir, songTitle, { singer: singerValue, category: songCategory });
  }
  const written = fs.statSync(dest);
  const meta = readSongMeta(targetDir)[songTitle];
  return {
    title: songTitle,
    category: songCategory,
    singer: meta?.singer || '',
    fileName: path.basename(dest),
    path: dest,
    bytes: written.size,
    replaced: existed && dest === target,
    unchanged: false
  };
}
