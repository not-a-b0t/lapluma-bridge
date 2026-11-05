#!/usr/bin/env node
// 把训练好的成曲按规范名发布进语音库（可选：同步到远端桥接的语音库）。
//
// 背景：以前每训一首歌都要手工做三件事 ——
//   ① 把成品按分类改名为 `羽毛笔-翻唱-<歌名>.mp3` / `纯音乐-<歌名>.mp3` 放进 audio/；
//   ② scp 到线上桥接的语音库；
//   ③ 改人格卡 / 提示词把新歌名登记进「能唱的歌」。
// 现在歌单由桥接实时扫描语音库生成（src/song-library.js），所以只需要 ①+②，
// 训练脚本最后一行调用本脚本即可；分类默认从文件名推断，歌手可用 --singer 记录：
//
//   node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3
//   node scripts/publish-song.mjs out/纯音乐-光州小曲.mp3 --category 纯音乐
//   node scripts/publish-song.mjs out/羽毛笔-翻唱-晴天.mp3 --singer 周杰伦
//   node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3 \
//     --remote Administrator@server:C:/qq-bridge/audio --ssh-key C:\Users\you\.ssh\key
//
// 也可以直接传一个目录（只收常见音频），或用 --title 指定歌名。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SONG_CATEGORIES, SONG_EXTS, groupLibrarySongs, installLibrarySong, inferSongTitle, listLibrarySongs,
  normalizeSongCategory, normalizeSongTitle, songTitleFromFile
} from '../src/song-library.js';
import { uploadSongToRemote } from '../src/song-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');

// ── 参数解析 ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    if (v !== undefined) flags.set(k, v);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags.set(k, argv[++i]);
    else flags.set(k, true);
  } else if (a.startsWith('-') && a.length > 1) {
    const [k, v] = a.slice(1).split('=');
    flags.set(k, v ?? true);
  } else {
    positional.push(a);
  }
}
const has = (k) => flags.has(k);
const val = (k, d = undefined) => (flags.has(k) ? (flags.get(k) === true ? '' : String(flags.get(k))) : d);

// ── 配置：语音库目录与线上地址 ───────────────────────────────────────────────
function loadConfig() {
  try {
    let text = fs.readFileSync(CONFIG_PATH, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function resolveLibraryDir() {
  const explicit = val('library') || val('voice-dir') || process.env.QQ_VOICE_DIR || process.env.VOICE_DIR;
  if (explicit) return path.resolve(String(explicit));
  const cfg = loadConfig();
  const dir = cfg.socialV2?.voice?.dir ?? cfg.voice?.dir;
  return dir ? path.resolve(ROOT, String(dir)) : path.join(ROOT, 'audio');
}

/**
 * 上传一首成品到远端语音库（scp）。
 * `--remote` 写法：`user@host:/远端/语音库/目录`（也接受反斜杠与结尾斜杠）。
 * 返回远端目标路径。失败抛错（CLI 以非 0 退出，训练脚本能感知）。
 */
function uploadRemote(localFile, { remote, key, quiet = false }) {
  // 实现与实时同步守护共用（src/song-sync.js），一处维护 scp 参数与错误文案。
  return uploadSongToRemote(localFile, { remote, key, quiet });
}

// ── 待发布文件：文件或目录（目录只收顶层音频） ───────────────────────────────
function expandInputs(inputs) {
  const files = [];
  for (const input of inputs) {
    const abs = path.resolve(input);
    let stat;
    try { stat = fs.statSync(abs); } catch { throw new Error(`找不到：${abs}`); }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        if (!SONG_EXTS.includes(path.extname(entry.name).toLowerCase())) continue;
        files.push(path.join(abs, entry.name));
      }
      continue;
    }
    if (!stat.isFile()) throw new Error(`不是文件：${abs}`);
    files.push(abs);
  }
  return files;
}

function usage() {
  console.log(`把训练成品发布进语音库（歌单由桥接扫描语音库自动生成）

用法：
  node scripts/publish-song.mjs <文件或目录> [选项]

选项：
  --title <歌名>          指定歌名（只在发布单个文件时有效；默认从文件名推断）
  --category <分类>       翻唱 / 纯音乐（默认从文件名推断，再不行按翻唱）
  --singer <歌手>         记录歌手，写进语音库的 歌曲信息.json（按歌手点歌用；可选）
  --library <目录>        语音库目录（默认 config.json socialV2.voice.dir，否则 <repo>/audio）
  --remote <user@host:目录>  入库后 scp 到线上桥接的语音库（每次训练完同步线上用）
  --ssh-key <私钥路径>    配合 --remote 的 SSH 私钥
  --no-overwrite          同名成品不覆盖，自动加 -2 / -3 后缀（默认覆盖：重训即替换）
  --quiet                 只输出错误
  --json                  机器可读输出（训练脚本收尾用）

例子：
  node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3
  node scripts/publish-song.mjs out/纯音乐-光州小曲.mp3 --category 纯音乐
  node scripts/publish-song.mjs out/羽毛笔-翻唱-晴天.mp3 --singer 周杰伦
  node scripts/publish-song.mjs out/ --remote Administrator@server:C:/qq-bridge/audio --ssh-key C:\\Users\\you\\.ssh\\key

规范名：翻唱「羽毛笔-翻唱-<歌名>」、纯音乐「纯音乐-<歌名>」，扩展名
        <mp3|wav|flac|m4a|ogg|opus|aac|wma>；压缩包风格「<歌名>(纯音乐)」也认。
`);
}

// ── 入口 ────────────────────────────────────────────────────────────────────
const quiet = has('quiet') || has('q') || has('json');
const jsonOutput = has('json');
const out = (...args) => { if (!quiet) console.log(...args); };

function publish() {
  if (has('help') || has('h')) { usage(); return 0; }
  if (!positional.length) {
    usage();
    throw new Error('缺少要发布成曲的文件或目录');
  }
  const overwrite = !has('no-overwrite');
  const libraryDir = resolveLibraryDir();
  const remote = val('remote');
  const sshKey = val('key') || val('ssh-key');
  const category = has('category') ? normalizeSongCategory(val('category')) : undefined;
  const singer = has('singer') ? String(val('singer') ?? '').trim() : undefined;
  if (has('singer') && !singer) throw new Error('--singer 需要歌手名（也可以不传，只发布歌名）');
  const files = expandInputs(positional);
  if (!files.length) throw new Error('输入里没有可发布的音频文件');

  if (has('title') && files.length > 1) {
    throw new Error('--title 只能用于单个文件；目录/多文件请让脚本按文件名推断歌名');
  }
  if (singer !== undefined && files.length > 1) {
    throw new Error('--singer 只能用于单个文件；一次发布多首时请分别指定歌手');
  }
  for (const file of files) {
    if (!songTitleFromFile(path.basename(file)) && !has('title')) {
      // 训练产物常常是 `羽毛笔-晴天.mp3` 这种（没有「翻唱」前缀），推断后仍可发布；
      // 这里只提示一声，方便发现传错了文件（比如原曲）。
      const guess = inferSongTitle(path.basename(file));
      out(`ℹ️  ${path.basename(file)} 不是规范成曲名，按「${guess || '未知'}」发布（可用 --title 指定）`);
    }
  }

  const installed = [];
  for (const file of files) {
    const title = has('title') ? normalizeSongTitle(val('title')) : undefined;
    const result = installLibrarySong(file, { dir: libraryDir, title, category, singer, overwrite });
    installed.push(result);
    const meta = [result.category, result.singer].filter(Boolean).join(' · ');
    out(`${result.unchanged ? '✅ 已在语音库' : '✅ 已入库'}  ${result.fileName}  [${meta}]  (${(result.bytes / 1024 / 1024).toFixed(2)} MB${result.replaced ? '，替换旧成品' : ''})`);
    out(`   ${result.path}`);
  }

  const uploads = [];
  if (remote) {
    for (const result of installed) {
      const remotePath = uploadRemote(result.path, { remote, key: sshKey, quiet: quiet || jsonOutput });
      uploads.push({ file: result.fileName, remotePath });
      out(`📤 已同步线上  ${remotePath}`);
    }
  }

  const songs = listLibrarySongs(libraryDir);
  const groups = groupLibrarySongs(songs);
  if (!jsonOutput) {
    out('');
    out(`歌单（${songs.length} 首，桥接下一次拼提示词时自动生效）：`);
    if (groups.length) {
      for (const group of groups) {
        out(`  ${group.category}（${group.songs.length} 首）：${group.songs.map((song) => song.singer ? `${song.title}（${song.singer}）` : song.title).join('、')}`);
      }
    } else {
      out('  （空）');
    }
    if (!remote) out('提示：要同步线上语音库，追加 --remote user@host:/远端/audio；只入库到本地时线上歌单不会变。');
  } else {
    console.log(JSON.stringify({
      ok: true,
      library: libraryDir,
      installed: installed.map(({ title, category: songCategory, singer: songSinger, fileName, path: filePath, bytes, replaced, unchanged }) => ({
        title, category: songCategory, singer: songSinger || null, fileName, path: filePath, bytes, replaced, unchanged
      })),
      uploads,
      categories: SONG_CATEGORIES,
      songs: songs.map((song) => song.title),
      songGroups: groups.map((group) => ({
        category: group.category,
        songs: group.songs.map((song) => ({ title: song.title, singer: song.singer || null }))
      }))
    }, null, 2));
  }
  return 0;
}

try {
  process.exitCode = publish();
} catch (error) {
  console.error(`❌ ${error?.message ?? error}`);
  process.exitCode = 1;
}
