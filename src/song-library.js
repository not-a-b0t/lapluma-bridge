// 语音库里的「成曲（翻唱）」：命名规范、扫描、查找与入库。
//
// 为什么单独一层：
//   以前「能唱的歌」是写死在人格卡 / 提示词里的，训练出一首新歌就要手动改文案，
//   而且改漏了就会出现「语音库里有这首歌、歌单里没有」的漂移。现在把**语音库目录**
//   当作唯一事实来源：按规范名扫一遍目录就知道有哪些成品，发布脚本（scripts/publish-song.mjs）
//   也只需要把文件按同一个规范名放进目录，歌单下一次拼提示词时自然就有了。
//
// 规范名：`羽毛笔-翻唱-<歌名>.<音频扩展名>`
//   历史前缀 `羽毛笔-RVC-<歌名>.mp3` 仍然认 —— 老语音库里还有一批这种成品，
//   不能因为改名就让它们从歌单里消失；同名时优先规范名。
//
// 本文件保持纯工具（无 config 单例、无网络），桥接与 CLI 共用同一套规则。
import fs from 'node:fs';
import path from 'node:path';
import { isAudioFile } from './voice-core.js';

/** 成品的规范前缀。 */
export const SONG_PREFIX = '羽毛笔-翻唱-';

/** 历史成品前缀（RVC 时代），只读兼容，不再作为新文件名。 */
export const LEGACY_SONG_PREFIXES = ['羽毛笔-RVC-'];

/** 能放进歌单、也能被桥接当整首成品播放的扩展名（按优先级排列，mp3 最通用）。 */
export const SONG_EXTS = ['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.wma'];

/** 歌名长度上限：Windows 路径 + QQ 文件名都留足余量。 */
const MAX_TITLE_CHARS = 80;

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

/**
 * 规范化歌名：去掉路径分隔符 / 控制字符 / Windows 保留字符，合并空白，剥掉重复前缀。
 * 结果可直接拼进文件名，不会造成目录穿越。
 */
export function normalizeSongTitle(title) {
  let text = String(title ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 用户可能把完整文件名当歌名传进来（`羽毛笔-翻唱-晴天`），剥掉已知前缀
  for (const prefix of [SONG_PREFIX, ...LEGACY_SONG_PREFIXES]) {
    if (text.startsWith(prefix)) text = text.slice(prefix.length).trim();
  }
  text = text.replace(/^[.\s\-–—_]+/, '').replace(/[.\s]+$/, '');
  if (!text) throw new Error('歌名不能为空（不能只包含路径分隔符 / 控制字符）');
  if (text === '.' || text === '..') throw new Error('歌名不合法');
  if (text.length > MAX_TITLE_CHARS) throw new Error(`歌名太长（${text.length} 字，最多 ${MAX_TITLE_CHARS}）`);
  return text;
}

/** 规范文件名：`羽毛笔-翻唱-<歌名><扩展名>`。 */
export function songFileName(title, ext = '.mp3') {
  return `${SONG_PREFIX}${normalizeSongTitle(title)}${normalizeSongExt(ext)}`;
}

/**
 * 从文件名里认出成曲歌名；不是成曲命名（原曲 / 台词 / 试听片段 / 非音频）返回 null。
 * 大小写不敏感（扩展名），前缀必须完整匹配，避免把 `羽毛笔-01-任命助理.mp3` 当成歌。
 */
export function songTitleFromFile(fileName) {
  const base = path.basename(String(fileName ?? ''));
  const ext = path.extname(base).toLowerCase();
  if (!SONG_EXTS.includes(ext)) return null;
  const stem = base.slice(0, -ext.length);
  for (const prefix of [SONG_PREFIX, ...LEGACY_SONG_PREFIXES]) {
    if (!stem.startsWith(prefix)) continue;
    const title = stem.slice(prefix.length).trim();
    return title || null;
  }
  return null;
}

/**
 * 训练产物的默认歌名：`羽毛笔-翻唱-晴天.mp3` / `羽毛笔-RVC-晴天.mp3` / `羽毛笔-晴天.mp3`
 * 都会得到「晴天」。显式传入 `--title` 时以传入值为准。
 */
export function inferSongTitle(fileName) {
  const base = path.basename(String(fileName ?? ''));
  const known = songTitleFromFile(base);
  if (known) return known;
  const ext = path.extname(base).toLowerCase();
  let stem = (SONG_EXTS.includes(ext) ? base.slice(0, -ext.length) : base).trim();
  if (stem.startsWith('羽毛笔-')) stem = stem.slice('羽毛笔-'.length);
  // 训练脚本常见中间产物后缀：晴天_conv.wav / 晴天-cover.mp3 / 晴天_rvc.wav
  stem = stem.replace(/[-_](?:conv|cover|rvc)$/i, '').trim();
  return stem;
}

/**
 * 扫语音库（只扫顶层，`tts/` 等子目录里的临时合成不算歌单）。
 * 返回 [{ title, fileName, path, bytes, mtimeMs, legacy }]，按歌名排序、同名去重：
 *   规范名优先于历史前缀；同前缀下 mp3 优先；再同则取更新的文件。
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
  const chosen = new Map();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const title = songTitleFromFile(entry.name);
    if (!title) continue;
    const full = path.join(root, entry.name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    const canonical = entry.name.startsWith(SONG_PREFIX);
    const ext = path.extname(entry.name).toLowerCase();
    const rank = (canonical ? 0 : 10) + (ext === '.mp3' ? 0 : 1);
    const candidate = {
      title,
      fileName: entry.name,
      path: full,
      bytes: stat.size,
      mtimeMs: stat.mtimeMs,
      legacy: !canonical,
      rank
    };
    const prev = chosen.get(title);
    const better = !prev
      || rank < prev.rank
      || (rank === prev.rank && (stat.mtimeMs > prev.mtimeMs
        || (stat.mtimeMs === prev.mtimeMs && entry.name.localeCompare(prev.fileName) < 0)));
    if (better) chosen.set(title, candidate);
  }
  return [...chosen.values()]
    .map(({ rank, ...song }) => song)
    .sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
}

/** 歌名列表（提示词里的【能唱的歌】直接用这个）。 */
export function listLibrarySongTitles(dir) {
  return listLibrarySongs(dir).map((song) => song.title);
}

/**
 * 在语音库里找一首歌：精确 → 忽略大小写 → 忽略空格/标点 → 问句里包含歌名。
 * 返回实际文件条目（不能靠「歌名反推文件名」，否则历史前缀 / 非 mp3 会找不到）。
 */
export function findLibrarySong(dir, query) {
  let want = String(query ?? '').trim();
  if (!want) return null;
  want = want.replace(/^(?:sing|tts)[:：]\s*/i, '').replace(/[|｜][\s\S]*$/, '').trim();
  if (!want) return null;
  const songs = listLibrarySongs(dir);
  if (!songs.length) return null;

  const lower = want.toLowerCase();
  const exact = songs.find((song) => song.title.toLowerCase() === lower);
  if (exact) return exact;

  const loose = (value) => String(value ?? '')
    .toLowerCase()
    .replace(/[\s\u3000\-_·'"“”‘’()（）[\]【】,，.。/\\]+/g, '');
  const wantLoose = loose(want);
  if (!wantLoose) return null;
  const looseExact = songs.find((song) => loose(song.title) === wantLoose);
  if (looseExact) return looseExact;

  // 「唱一下晴天」：问句里带着歌名。取最长的命中标题，避免短标题误命中。
  const contained = songs
    .filter((song) => loose(song.title) && wantLoose.includes(loose(song.title)))
    .sort((a, b) => b.title.length - a.title.length)[0];
  if (contained) return contained;

  // 反过来：歌名里包含查询串（少打几个字），取最短的，避免「晴」命中太多奇怪结果。
  const partial = songs
    .filter((song) => loose(song.title).includes(wantLoose))
    .sort((a, b) => a.title.length - b.title.length)[0];
  return partial ?? null;
}

/**
 * 把训练成品按规范名放进语音库（原子写入：先写临时文件再改名，避免桥接扫到半个文件）。
 *
 * @param {string} src 成品音频路径（任意文件名，可以是训练目录里的临时输出）
 * @param {object} opts
 *   dir       语音库目录（`socialV2.voice.dir` 解析后的绝对路径）
 *   title     歌名；不传时从文件名推断
 *   overwrite 同名时覆盖（默认 true —— 重训同一首歌就应该替换旧成品）；false 时加 `-2` 后缀
 * 返回 { title, fileName, path, bytes, replaced, unchanged }
 */
export function installLibrarySong(src, { dir, title = null, overwrite = true } = {}) {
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
  const songTitle = normalizeSongTitle(title ?? inferSongTitle(path.basename(source)));
  const target = path.join(targetDir, songFileName(songTitle, ext));

  // 已经就是库里的这个文件：什么都不用做（避免自己复制自己）
  if (path.resolve(target) === source) {
    return { title: songTitle, fileName: path.basename(target), path: target, bytes: stat.size, replaced: false, unchanged: true };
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
  const written = fs.statSync(dest);
  return {
    title: songTitle,
    fileName: path.basename(dest),
    path: dest,
    bytes: written.size,
    replaced: existed && dest === target,
    unchanged: false
  };
}
