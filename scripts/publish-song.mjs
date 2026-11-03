#!/usr/bin/env node
// 把训练好的成曲按规范名发布进语音库（可选：同步到远端桥接的语音库）。
//
// 背景：以前每训一首歌都要手工做三件事 ——
//   ① 把成品改名为 `羽毛笔-翻唱-<歌名>.mp3` 放进 audio/；
//   ② scp 到线上桥接的语音库；
//   ③ 改人格卡 / 提示词把新歌名登记进「能唱的歌」。
// 现在歌单由桥接实时扫描语音库生成（src/song-library.js），所以只需要 ①+②，
// 训练脚本最后一行调用本脚本即可：
//
//   node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3
//   node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3 \
//     --remote Administrator@server:C:/qq-bridge/audio --ssh-key C:\Users\you\.ssh\key
//
// 也可以直接传一个目录（只收常见音频），或用 --title 指定歌名。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SONG_EXTS, installLibrarySong, inferSongTitle, listLibrarySongs, normalizeSongTitle, songTitleFromFile
} from '../src/song-library.js';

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

function localBin(name) {
  if (process.platform !== 'win32') return name;
  const sys = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const exe = path.join(sys, 'System32', 'OpenSSH', `${name}.exe`);
  return fs.existsSync(exe) ? exe : name;
}

/**
 * 上传一首成品到远端语音库（scp）。
 * `--remote` 写法：`user@host:/远端/语音库/目录`（也接受反斜杠与结尾斜杠）。
 * 返回远端目标路径。失败抛错（CLI 以非 0 退出，训练脚本能感知）。
 */
function uploadRemote(localFile, { remote, key, quiet = false }) {
  const spec = String(remote ?? '').trim();
  const sep = spec.indexOf(':');
  if (sep <= 0 || sep === spec.length - 1) {
    throw new Error('--remote 格式应为 user@host:/远端/语音库/目录');
  }
  const dirPart = spec.slice(0, sep + 1) + spec.slice(sep + 1).replace(/\\/g, '/').replace(/[\\/]+$/, '');
  const remotePath = `${dirPart}/${path.basename(localFile)}`;
  const args = ['-q', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new'];
  if (key) args.push('-i', path.resolve(String(key)));
  args.push(localFile, remotePath);
  // sandbox 下 piped stdio 会被拒绝；这里只关心退出码，所以继承终端（--json/--quiet 时静默）。
  const result = spawnSync(localBin('scp'), args, { stdio: quiet ? 'ignore' : 'inherit', windowsHide: true });
  if (result.error) throw new Error(`scp 启动失败：${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`scp 上传失败（退出码 ${result.status}）${quiet ? '：去掉 --quiet/--json 重跑可看到 ssh 的具体报错' : ''}`);
  }
  return remotePath;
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
  --library <目录>        语音库目录（默认 config.json socialV2.voice.dir，否则 <repo>/audio）
  --remote <user@host:目录>  入库后 scp 到线上桥接的语音库（每次训练完同步线上用）
  --ssh-key <私钥路径>    配合 --remote 的 SSH 私钥
  --no-overwrite          同名成品不覆盖，自动加 -2 / -3 后缀（默认覆盖：重训即替换）
  --quiet                 只输出错误
  --json                  机器可读输出（训练脚本收尾用）

例子：
  node scripts/publish-song.mjs out/羽毛笔-翻唱-群青.mp3
  node scripts/publish-song.mjs out/ --remote Administrator@server:C:/qq-bridge/audio --ssh-key C:\\Users\\you\\.ssh\\key

规范名：羽毛笔-翻唱-<歌名>.<mp3|wav|flac|m4a|ogg|opus|aac|wma>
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
  const files = expandInputs(positional);
  if (!files.length) throw new Error('输入里没有可发布的音频文件');

  if (has('title') && files.length > 1) {
    throw new Error('--title 只能用于单个文件；目录/多文件请让脚本按文件名推断歌名');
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
    const result = installLibrarySong(file, { dir: libraryDir, title, overwrite });
    installed.push(result);
    out(`${result.unchanged ? '✅ 已在语音库' : '✅ 已入库'}  ${result.fileName}  (${(result.bytes / 1024 / 1024).toFixed(2)} MB${result.replaced ? '，替换旧成品' : ''})`);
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
  if (!jsonOutput) {
    out('');
    out(`歌单（${songs.length} 首，桥接下一次拼提示词时自动生效）：`);
    out(songs.length ? `  ${songs.map((song) => song.title).join('、')}` : '  （空）');
    if (!remote) out('提示：要同步线上语音库，追加 --remote user@host:/远端/audio；只入库到本地时线上歌单不会变。');
  } else {
    console.log(JSON.stringify({
      ok: true,
      library: libraryDir,
      installed: installed.map(({ title, fileName, path: filePath, bytes, replaced, unchanged }) => ({ title, fileName, path: filePath, bytes, replaced, unchanged })),
      uploads,
      songs: songs.map((song) => song.title)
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
