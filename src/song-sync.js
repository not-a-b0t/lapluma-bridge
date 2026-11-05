// 曲库实时同步：把新训练的成曲收进语音库，并（可选）同步到线上桥接的语音库。
//
// 为什么单独一层：
//   `publish-song.mjs` 是一次性命令，训练完要有人记得跑。训练流程（RVC WebUI、批处理、
//   agent 临时脚本）各不相同，桥接不该要求每次手工同步。这里把「扫描目录 → 判断文件写完 →
//   入库 → 上传 → 去重」拆成可复用、可测试的纯逻辑，守护脚本（scripts/sync-song-library.mjs）
//   只负责定时调用，一次失败下一轮自然重试。
//
// 边界：
//   · 只扫目录**顶层**、只认常见音频扩展名（与 song-library 共用同一份列表）；
//   · 上传只做 scp 覆盖同名文件，没有删除 / 改名远端的逻辑（删歌仍需人工）；
//   · 状态文件只记文件签名（大小 + 修改时间），不保存任何凭据。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SONG_EXTS, listLibrarySongs } from './song-library.js';

const AUDIO_EXTS = new Set(SONG_EXTS);

/** 是否是同步候选文件名：常见音频扩展名，且不是隐藏文件（.publish-* 临时文件）。 */
export function isSyncableAudio(fileName) {
  const base = path.basename(String(fileName ?? ''));
  if (!base || base.startsWith('.')) return false;
  return AUDIO_EXTS.has(path.extname(base).toLowerCase());
}

/**
 * 列出目录顶层的同步候选，按文件名稳定排序。
 * 返回 [{ path, fileName, bytes, mtimeMs }]；目录不存在时返回空数组（还没开始训练）。
 */
export function listAudioFiles(dir) {
  const root = path.resolve(String(dir ?? '.'));
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSyncableAudio(entry.name)) continue;
    const full = path.join(root, entry.name);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (!stat.isFile()) continue;
    files.push({ path: full, fileName: entry.name, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  return files.sort((a, b) => a.fileName.localeCompare(b.fileName, 'zh-Hans-CN'));
}

/** 文件签名：大小 + 修改时间（毫秒取整）。签名不变就不重复入库 / 上传。 */
export function fileSignature(file) {
  return `${Math.max(0, Number(file?.bytes) || 0)}:${Math.round(Number(file?.mtimeMs) || 0)}`;
}

/**
 * 等文件写完再处理：连续两次扫描大小和修改时间都没变，且距离最后一次修改已过
 * `settleMs`，才认为文件稳定 —— 训练 / 拷贝中途的半成品不会进语音库。
 *
 * 每个签名只返回一次；处理失败时调用 `retry(filePath)` 让它下一轮再试。
 */
export class FileStabilityTracker {
  constructor({ settleMs = 2000, now = Date.now } = {}) {
    this.settleMs = Math.max(0, Number(settleMs) || 0);
    this.now = now;
    this.seen = new Map();
    this.done = new Map();
  }

  /** @param {Array<{path:string,bytes:number,mtimeMs:number}>} files */
  settled(files) {
    const now = this.now();
    const ready = [];
    const alive = new Set();
    for (const file of Array.isArray(files) ? files : []) {
      const key = file.path;
      alive.add(key);
      const signature = fileSignature(file);
      if (this.done.get(key) === signature) continue;
      const prev = this.seen.get(key);
      if (!prev || prev.signature !== signature) {
        // 第一次见到（或大小/时间变了）：重新计时，下一轮再看。
        this.seen.set(key, { signature, since: now });
        continue;
      }
      // 修改时间在未来（跨机拷贝 / 系统时钟回拨）时不能把文件永久卡住：只按观察窗口判定。
      const ageMs = now - file.mtimeMs;
      const mtimeReady = ageMs < 0 || ageMs >= this.settleMs;
      if (file.bytes > 0 && now - prev.since >= this.settleMs && mtimeReady) {
        this.done.set(key, signature);
        ready.push(file);
      }
    }
    for (const key of this.seen.keys()) if (!alive.has(key)) this.seen.delete(key);
    for (const key of this.done.keys()) if (!alive.has(key)) this.done.delete(key);
    return ready;
  }

  /** 处理失败后允许同一文件下一轮重试。 */
  retry(filePath) {
    this.done.delete(filePath);
  }

  reset() {
    this.seen.clear();
    this.done.clear();
  }
}

/**
 * 同步状态（默认 `state/song-sync.json`，不入库）：
 *   installed[源文件绝对路径] = 签名 —— 训练目录里的成品已经入库过，重启不重复处理；
 *   uploaded[语音库文件名]   = 签名 —— 已经 scp 到线上，重启不重复上传。
 * 状态文件损坏时按空状态处理：最多重新同步一次，不会丢文件。
 */
export class SyncState {
  constructor(file) {
    this.file = path.resolve(String(file));
    this.installed = {};
    this.uploaded = {};
    this.dirty = false;
  }

  load() {
    this.installed = {};
    this.uploaded = {};
    this.dirty = false;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return this;
    }
    if (!raw || typeof raw !== 'object') return this;
    this.installed = keepSignatures(raw.installed);
    this.uploaded = keepSignatures(raw.uploaded);
    return this;
  }

  installedSignature(sourcePath) {
    return this.installed[path.resolve(String(sourcePath))] ?? null;
  }

  markInstalled(sourcePath, file) {
    this.installed[path.resolve(String(sourcePath))] = fileSignature(file);
    this.dirty = true;
  }

  uploadedSignature(fileName) {
    return this.uploaded[String(fileName)] ?? null;
  }

  markUploaded(fileName, file) {
    this.uploaded[String(fileName)] = fileSignature(file);
    this.dirty = true;
  }

  save() {
    if (!this.dirty) return false;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    const body = `${JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      installed: this.installed,
      uploaded: this.uploaded
    }, null, 2)}\n`;
    try {
      fs.writeFileSync(tmp, body);
      fs.renameSync(tmp, this.file);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch {}
      throw new Error(`写入同步状态失败：${error?.message ?? error}`);
    }
    this.dirty = false;
    return true;
  }
}

function keepSignatures(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, signature] of Object.entries(value)) {
    if (typeof signature === 'string' && /^\d+:\d+$/.test(signature)) out[key] = signature;
  }
  return out;
}

/**
 * 解析 `--remote` 写法：`user@host:/远端/语音库/目录`（也接受反斜杠与结尾斜杠）。
 * 返回 { host, dir }，其中 dir 已统一成正斜杠、去掉结尾斜杠。
 */
export function parseRemoteSpec(remote) {
  const spec = String(remote ?? '').trim();
  const sep = spec.indexOf(':');
  if (sep <= 0 || sep === spec.length - 1) {
    throw new Error('--remote 格式应为 user@host:/远端/语音库/目录');
  }
  const host = spec.slice(0, sep);
  const dir = spec.slice(sep + 1).replace(/\\/g, '/').replace(/[\\/]+$/, '');
  if (!host || !dir) throw new Error('--remote 格式应为 user@host:/远端/语音库/目录');
  return { host, dir };
}

/** 拼 scp 参数：远端路径用文件名（与语音库里的规范名一致），凭据只走 SSH 密钥。 */
export function buildRemoteUploadArgs({ localFile, remote, key = '' }) {
  const { host, dir } = parseRemoteSpec(remote);
  const remotePath = `${host}:${dir}/${path.basename(String(localFile))}`;
  const args = ['-q', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new'];
  if (key) args.push('-i', path.resolve(String(key)));
  args.push(path.resolve(String(localFile)), remotePath);
  return { remotePath, args };
}

/** Windows 自带 OpenSSH 的 scp 不在 PATH 上（本机 node 也不在），优先用绝对路径。 */
export function findScpBinary({ platform = process.platform, systemRoot = process.env.SystemRoot || process.env.WINDIR } = {}) {
  if (platform !== 'win32') return 'scp';
  const exe = path.join(systemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'scp.exe');
  return fs.existsSync(exe) ? exe : 'scp';
}

/**
 * 把一首成品 scp 到远端语音库，返回远端路径；失败抛错（调用方决定是否重试）。
 * `spawn` 可注入，测试不需要真的连服务器。
 */
export function uploadSongToRemote(localFile, {
  remote,
  key = '',
  quiet = false,
  spawn = spawnSync,
  scpPath = findScpBinary()
} = {}) {
  const source = path.resolve(String(localFile ?? ''));
  if (!fs.existsSync(source)) throw new Error(`找不到要同步的音频：${source}`);
  const { remotePath, args } = buildRemoteUploadArgs({ localFile: source, remote, key });
  const result = spawn(scpPath, args, { stdio: quiet ? 'ignore' : 'inherit', windowsHide: true });
  if (result?.error) throw new Error(`scp 启动失败：${result.error.message}`);
  if (result?.status !== 0) {
    throw new Error(`scp 上传失败（退出码 ${result?.status ?? 'unknown'}）${quiet ? '：去掉静默参数（--quiet/--json）重跑可看到 ssh 的具体报错' : ''}`);
  }
  return remotePath;
}

/**
 * 一次同步：先把 `watchDirs` 里稳定的成品入库，再把语音库里签名变了的成曲上传。
 * 返回 { installed, uploaded, failed } 供 CLI 打印；不改变远端文件集合（只覆盖同名）。
 */
export function syncPass(ctx) {
  const summary = { installed: [], uploaded: [], planned: { install: 0, upload: 0 }, failed: 0 };
  for (const dir of ctx.watchDirs ?? []) {
    const files = listAudioFiles(dir);
    // 一次性模式不等待稳定窗口（调用者是训练完成后主动跑），但空文件仍跳过。
    const ready = ctx.once ? files.filter((file) => file.bytes > 0) : ctx.tracker.settled(files);
    for (const file of ready) {
      const signature = fileSignature(file);
      if (ctx.state.installedSignature(file.path) === signature) continue;
      if (ctx.dryRun) {
        summary.planned.install += 1;
        ctx.log(`[dry-run] 会入库 ${file.fileName}`);
        continue;
      }
      try {
        const result = ctx.install(file.path);
        ctx.state.markInstalled(file.path, file);
        ctx.state.save();
        summary.installed.push(result);
        ctx.log(`${result.unchanged ? '✅ 已在语音库' : '📥 已入库'} ${result.fileName}`);
      } catch (error) {
        summary.failed += 1;
        ctx.reportOnce(`install:${file.path}:${signature}`, `❌ 入库失败 ${file.fileName}：${error?.message ?? error}`);
        if (!ctx.once) ctx.tracker.retry(file.path);
      }
    }
  }

  for (const song of listLibrarySongs(ctx.libraryDir)) {
    const signature = fileSignature(song);
    if (ctx.state.uploadedSignature(song.fileName) === signature) continue;
    if (!ctx.remote) continue;
    if (ctx.dryRun) {
      summary.planned.upload += 1;
      ctx.log(`[dry-run] 会同步 ${song.fileName} → ${ctx.remote}`);
      continue;
    }
    try {
      const upload = ctx.upload ?? uploadSongToRemote;
      const remotePath = upload(song.path, {
        remote: ctx.remote,
        key: ctx.sshKey,
        quiet: ctx.quiet
      });
      ctx.state.markUploaded(song.fileName, song);
      ctx.state.save();
      summary.uploaded.push(song.fileName);
      ctx.log(`📤 已同步 ${song.fileName} → ${remotePath}`);
    } catch (error) {
      summary.failed += 1;
      ctx.reportOnce(`upload:${song.fileName}:${signature}`, `❌ 同步失败 ${song.fileName}：${error?.message ?? error}`);
    }
  }
  return summary;
}
