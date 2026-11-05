#!/usr/bin/env node
// 曲库实时同步守护：新训练的成曲自动入库，并同步到线上桥接的语音库。
//
// 以前训练完要有人记得跑 `scripts/publish-song.mjs ... --remote ...`，漏一次线上歌单就
// 少一首。这个守护进程把这一步变成自动的：
//   · 语音库里出现新成曲（`羽毛笔-翻唱-*`，或历史 `羽毛笔-RVC-*`）→ 立刻 scp 到线上；
//   · `--watch` 指向训练成品目录时，新音频先按规范名原子入库，再跟着上传；
//   · 处理记录写在 `state/song-sync.json`，重启不会重复上传 / 重复入库。
//
// 用法：
//   node scripts/sync-song-library.mjs --watch out/ \
//     --remote user@host:/远端/语音库/audio --ssh-key ~/.ssh/key
//   node scripts/sync-song-library.mjs --once        # 扫一遍就退出（补同步）
//   node scripts/sync-song-library.mjs --dry-run     # 只打印会做什么
//
// 配置：`config.json` 的 `socialV2.voice.sync`（watchDirs / remote / sshKey / pollMs /
// settleMs / state），命令行参数优先。语音库目录仍取 `socialV2.voice.dir`。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installLibrarySong } from '../src/song-library.js';
import {
  FileStabilityTracker,
  SyncState,
  parseRemoteSpec,
  syncPass
} from '../src/song-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');

// ── 参数解析（与 publish-song.mjs 保持同一套写法） ───────────────────────────
const argv = process.argv.slice(2);
const flags = new Map();
const watchArgs = [];
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    if (k === 'watch') {
      if (v !== undefined) watchArgs.push(v);
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) watchArgs.push(argv[++i]);
      else throw new Error('--watch 需要一个目录参数');
    } else if (v !== undefined) flags.set(k, v);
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

function loadConfig() {
  try {
    let text = fs.readFileSync(CONFIG_PATH, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function positiveNumber(value, fallback, { min = 1 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.round(n);
}

function resolveSettings() {
  const cfg = loadConfig();
  const voiceCfg = cfg.socialV2?.voice ?? cfg.voice ?? {};
  const syncCfg = (voiceCfg.sync && typeof voiceCfg.sync === 'object') ? voiceCfg.sync : {};
  const libraryDir = path.resolve(ROOT, String(val('library') || val('voice-dir') || voiceCfg.dir || 'audio'));
  const configuredDirs = Array.isArray(syncCfg.watchDirs) ? syncCfg.watchDirs : [];
  const watchDirs = (watchArgs.length ? watchArgs : configuredDirs)
    .map((dir) => path.resolve(ROOT, String(dir)))
    .filter((dir, index, all) => all.indexOf(dir) === index);
  const remote = String(val('remote') ?? syncCfg.remote ?? '').trim();
  const sshKey = String(val('key') || val('ssh-key') || syncCfg.sshKey || '').trim();
  const stateFile = path.resolve(ROOT, String(val('state') || syncCfg.state || path.join('state', 'song-sync.json')));
  const pollMs = positiveNumber(val('poll-ms') ?? syncCfg.pollMs, 2000, { min: 100 });
  const settleMs = positiveNumber(val('settle-ms') ?? syncCfg.settleMs, 2000, { min: 0 });
  return {
    libraryDir,
    watchDirs,
    remote,
    sshKey,
    stateFile,
    pollMs,
    settleMs,
    once: has('once'),
    dryRun: has('dry-run'),
    quiet: has('quiet') || has('q')
  };
}

function usage() {
  console.log(`曲库实时同步：新训练成曲自动入库 + 同步线上语音库

用法：
  node scripts/sync-song-library.mjs [选项]

选项：
  --watch <目录>          训练成品目录（可重复；新音频按规范名入库后上传）
  --library <目录>        本地语音库目录（默认 config.json socialV2.voice.dir，否则 <repo>/audio）
  --remote <user@host:目录>  线上桥接的语音库（scp 覆盖同名文件）
  --ssh-key <私钥路径>    配合 --remote 的 SSH 私钥
  --state <文件>          同步状态文件（默认 state/song-sync.json）
  --poll-ms <毫秒>        扫描间隔（默认 2000）
  --settle-ms <毫秒>      文件大小/修改时间稳定多久才处理（默认 2000；--once 不等待）
  --once                  只同步一遍就退出（补历史 / 排障）
  --dry-run               只打印会入库/上传什么，不写库也不上传（隐含 --once）
  --quiet                 只输出错误

不带参数时的默认行为：只把语音库里新出现/有变化的成曲同步到 --remote；没配 --remote
也没有 --watch 时什么都不会做，直接报错。

示例：
  node scripts/sync-song-library.mjs --watch out/ \\
    --remote user@host:/远端/语音库/audio --ssh-key ~/.ssh/key
  node scripts/sync-song-library.mjs --once --remote user@host:/远端/语音库/audio
`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function timePrefix() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

async function main() {
  if (has('help') || has('h')) { usage(); return 0; }
  if (positional.length) throw new Error(`不认识的参数：${positional.join(' ')}（要指定目录请用 --watch）`);

  const settings = resolveSettings();
  if (!settings.remote && settings.watchDirs.length === 0) {
    throw new Error('没有同步目标：用 --remote 指定线上语音库，或用 --watch 指定训练成品目录（可重复）');
  }
  if (settings.remote) parseRemoteSpec(settings.remote); // 参数写错时立刻报错，别等第一首歌

  const state = new SyncState(settings.stateFile).load();
  const reported = new Set();
  const log = (...args) => { if (!settings.quiet) console.log(timePrefix(), ...args); };
  const ctx = {
    libraryDir: settings.libraryDir,
    watchDirs: settings.watchDirs,
    remote: settings.remote,
    sshKey: settings.sshKey,
    quiet: settings.quiet,
    once: settings.once || settings.dryRun,
    dryRun: settings.dryRun,
    state,
    tracker: new FileStabilityTracker({ settleMs: settings.settleMs }),
    install: (file) => installLibrarySong(file, { dir: settings.libraryDir, overwrite: true }),
    log,
    reportOnce(key, message) {
      if (reported.has(key)) return;
      reported.add(key);
      console.error(timePrefix(), message);
    }
  };

  const first = syncPass(ctx);
  if (ctx.dryRun) {
    log(`✅ dry-run 完成：会入库 ${first.planned.install} 首，会同步 ${first.planned.upload} 首`);
    return 0;
  }
  if (settings.once) {
    log(`✅ 本次处理完成：入库 ${first.installed.length} 首，同步 ${first.uploaded.length} 首${first.failed ? `，失败 ${first.failed} 处` : ''}`);
    return first.failed ? 1 : 0;
  }

  log(`👀 曲库同步守护已启动：语音库 ${settings.libraryDir}`
    + `${settings.watchDirs.length ? `；训练目录 ${settings.watchDirs.join('、')}` : ''}`
    + `${settings.remote ? `；线上 ${settings.remote}` : ''}`);

  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  while (!stopping) {
    await sleep(settings.pollMs);
    if (stopping) break;
    try {
      syncPass(ctx);
    } catch (error) {
      console.error(timePrefix(), `❌ 本轮同步失败：${error?.message ?? error}`);
    }
  }
  try { state.save(); } catch (error) { console.error(timePrefix(), `❌ ${error?.message ?? error}`); }
  log('👋 曲库同步守护已停止');
  return 0;
}

main().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  console.error(`❌ ${error?.message ?? error}`);
  process.exitCode = 1;
});
