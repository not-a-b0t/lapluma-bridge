/**
 * JM 漫画下载 · 群指令桥（`/jm <albumId>`）
 *
 * 群里有人发 `/jm 123456` 时，桥接**自己**把活接掉：调本机已装好的 jmcomic 下载，
 * 再把图发回这个群。刻意不交给模型做，理由有三个：
 *   1. 省 token —— 这是纯命令，不该占一轮对话上下文；
 *   2. 快 —— 不用等模型排队、不用等它决定调用哪个工具；
 *   3. 稳 —— 不受人格/记忆/上下文影响，`/jm` 永远是同一套行为。
 *
 * 下载器是用户自己装的那套（D:\肥鱼\tools\jmcomic），桌面的「漫画下载」开关
 * 通过 `.disabled` 标记文件生效 —— 这里也认那个标记，不另起一套开关。
 *
 * 本模块只做「解析指令 / 生成配置 / 跑进程 / 收图」，发送交给 bridge.js
 * （那里才有 OneBot 连接、限流和「只私聊输出」等闸门）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

/** 默认值；config.json 里写了 `jmcomic: {...}` 就以配置为准。 */
export const JM_DEFAULTS = {
  // 默认值按「换台机器也能跑」写：可执行文件只写名字（能不能找到由 --check 告诉你）。
  // 你机器上的路径请写在 config.json 里，别改这里 —— 改这里以后升级包会被覆盖掉。
  exe: 'jmcomic',
  option: './option.yml',
  flag: './.disabled',
  outDir: './漫画',
  maxImages: 20,
  imagesPerMessage: 3,
  cooldownMs: 90_000,
  ownerOnly: false,
  // 按条数清理默认关：别人的磁盘不该被我自动删。
  maxAlbums: 0,
  pruneCount: 4,
  timeoutMs: 10 * 60_000,
  useCache: true,
  maxImageBytes: 8 * 1024 * 1024,
  maxJobLogChars: 6000,
  sendMode: 'pdf',
  maxPdfBytes: 100 * 1024 * 1024,
  pythonPath: 'python',
  // 按时间清理也默认关（0 = 永久保留）。
  keepBusinessDays: 0,
  shred: true,
  sweepIntervalMs: 30 * 60_000
};

export const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

/**
 * 从 OneBot 消息段里取纯文本（只认 text 段）。
 *
 * 为什么不复用 bridge 的 segmentsToText：那是 async 的，会把 @ 解析成群名片、
 * 还会拉引用消息，对一条 `/jm 123456` 属于纯浪费；命令解析只需要字面文本。
 */
export function plainTextOfSegments(segments) {
  if (!Array.isArray(segments)) return '';
  const parts = [];
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    if (seg.type === 'text') parts.push(String(seg.data?.text ?? ''));
  }
  // 全角斜杠、全角空格都当半角处理：手机会自动替换输入法标点
  return parts.join('').replace(/[／]/g, '/').replace(/[\u3000\u00a0]/g, ' ').trim();
}

const CMD_RE = /^\/?\s*jm\s*([0-9]{1,9}|p[0-9]{1,9})?$/i;

/**
 * 解析 `/jm` 指令。
 * @returns {null | {type:'usage'} | {type:'download', id:string, albumId:string, photoId:string|null, raw:string}}
 *   null = 不是指令（交给正常链路）；usage = 只有指令没带号。
 */
export function parseJmCommand(text) {
  // 全角斜杠/全角空格都先归一半角：手机上输入法会自动替换标点
  const raw = String(text ?? '').replace(/[／]/g, '/').replace(/[\u3000\u00a0]/g, ' ').trim();
  if (!raw) return null;
  // 允许 `/jm`、`jm`、`/jm 123`、`jm123`、`/jm p456`
  const m = CMD_RE.exec(raw);
  if (!m) return null;
  const token = m[1];
  if (!token) return { type: 'usage' };
  const isPhoto = /^[pP]/.test(token);
  const id = isPhoto ? token : token;
  const digits = token.replace(/^[pP]/, '');
  if (!digits || digits === '0') return { type: 'usage' };
  return {
    type: 'download',
    id: isPhoto ? `p${digits}` : digits,
    albumId: isPhoto ? null : digits,
    photoId: isPhoto ? `p${digits}` : null,
    raw
  };
}

/** 下载开关是否打开（桌面「漫画下载」开关就是写这个标记文件）。 */
export function jmEnabledFlag(flagPath) {
  try {
    return !fs.existsSync(flagPath);
  } catch {
    return true;
  }
}

/**
 * 生成这一单专用的 option 文件。
 *
 * 为什么不直接改用户的 option.yml：那个文件是用户自己维护的（目录规则、代理、
 * 线程数都在里面），改它等于替用户做决定。这里复制一份、只覆盖 `dir_rule`：
 *   · base_dir → 本单专属目录（结束就能整目录删/整目录复用）
 *   · rule → `Bd_Pindex`（按章节序号分文件夹；相对路径天然带顺序，收图不用猜）
 */
export function makeOptionFile(baseOptionPath, jobDir, destPath) {
  const text = fs.readFileSync(baseOptionPath, 'utf8');
  const safeDir = String(jobDir).replace(/\\/g, '/').replace(/'/g, "''");
  let hits = 0;
  let out = text.replace(/^(\s*base_dir:\s*).*$/m, (_m, head) => {
    hits += 1;
    return `${head}'${safeDir}'`;
  });
  out = out.replace(/^(\s*rule:\s*).*$/m, (_m, head) => {
    hits += 1;
    return `${head}'Bd_Pindex'`;
  });
  if (hits !== 2) {
    throw new Error(`option.yml 结构不符合预期（base_dir/rule 命中 ${hits}/2 处），不敢改写`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, out);
  return out;
}

/** 自然序比较：`10.jpg` 要排在 `9.jpg` 后面。 */
const naturalKey = (s) =>
  String(s)
    .split(/(\d+)/)
    .filter((x) => x !== '')
    .map((x) => (/^\d+$/.test(x) ? Number(x) : x));

function naturalCompare(a, b) {
  const ka = naturalKey(a);
  const kb = naturalKey(b);
  for (let i = 0; i < Math.max(ka.length, kb.length); i += 1) {
    const x = ka[i];
    const y = kb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y;
    } else {
      const sx = String(x);
      const sy = String(y);
      if (sx !== sy) return sx < sy ? -1 : 1;
    }
  }
  return 0;
}

/** 递归收集图片，按相对路径自然序排好（章节 → 页）。 */
export function collectImages(rootDir) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) {
        out.push(full);
      }
    }
  };
  if (!fs.existsSync(rootDir)) return [];
  walk(rootDir);
  const base = path.resolve(rootDir);
  return out
    .map((file) => ({ file, rel: path.relative(base, file).replace(/\\/g, '/') }))
    .sort((a, b) => naturalCompare(a.rel, b.rel));
}

/** 跑一次 jmcomic，收敛成 { ok, code, stdout, stderr, timedOut }，不抛异常。 */
export function runJmcomic({ exe, id, optionFile, timeoutMs, maxLogChars, onLog }) {
  return new Promise((resolve) => {
    if (!fs.existsSync(exe)) {
      resolve({ ok: false, code: -1, stdout: '', stderr: `找不到下载器：${exe}`, timedOut: false });
      return;
    }
    // 别人的机器上多半没有 jmcomic.exe，只有 `pip install jmcomic` 装出来的模块。
    // 所以 exe 指到 python 就自动改成 `-m jmcomic`，不用多一个配置项。
    // ⚠️ 不能用 `-m jmcomic`：那个包没有 __main__，实测报
    //    "No module named jmcomic.__main__; 'jmcomic' is a package and cannot be directly executed"
    // 官方的 jmcomic.exe 内部就是调 jmcomic.cli.main，这里照抄，行为跟直接用 exe 一致。
    const isPythonLauncher = /(^|[\\/])(python|python3|py)(w)?(\.exe)?$/i.test(String(exe));
    const args = isPythonLauncher
      ? ['-c', 'import sys; from jmcomic.cli import main; main()', id, '--option', optionFile, '--no-progress']
      : [id, '--option', optionFile, '--no-progress'];
    let child;
    try {
      child = spawn(exe, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        // ⚠️ 必须强制 python 用 UTF-8 输出：Windows 中文环境下 python 默认按 cp936
        // 编码标准输出，桥接按 utf8 解出来全是乱码（实测「该本子不存在」变成一堆问号），
        // 失败原因就翻不成人话了。
        //
        // ⚠️ 但**不能**顺手加 PYTHONUTF8=1：那会把 python 的文件系统编码也切成 UTF-8，
        // 而 libcurl 是按 ANSI 解码路径的，于是它读不到 `D:\肥鱼\...\cacert.pem`，
        // 全部请求变成 `curl: (77) error adding trust anchors` —— 实测整站都连不上。
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
      });
    } catch (error) {
      resolve({ ok: false, code: -1, stdout: '', stderr: String(error?.message ?? error), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = Number(maxLogChars) || 6000;
    const append = (prev, chunk) => {
      const next = prev + chunk.toString('utf8');
      return next.length > cap ? next.slice(-cap) : next;
    };
    child.stdout?.on('data', (chunk) => {
      stdout = append(stdout, chunk);
      onLog?.(chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk) => {
      stderr = append(stderr, chunk);
      onLog?.(chunk.toString('utf8'));
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
    }, Math.max(10_000, Number(timeoutMs) || 600_000));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: `${stderr}\n${error?.message ?? error}`.trim(), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // ⚠️ jmcomic 失败时**退出码仍是 0**（异常被它自己 catch 掉、traceback 打到 stdout），
      // 实测 id 不存在也返回 0。所以不能只看退出码，必须看输出里的异常类型。
      const fatal = detectJmFatal(stdout, stderr);
      resolve({ ok: code === 0 && !timedOut && !fatal, code: code ?? -1, stdout, stderr, timedOut, fatal });
    });
  });
}

/**
 * 从 jmcomic 的输出里认出「这次没成」。
 *
 * 为什么必须靠文本：jmcomic 的 CLI 把异常自己 catch 了，退出码恒为 0，
 * 只有 stdout 里的 traceback 能说明问题。返回异常类名（稳定、可判）或 null。
 */
export function detectJmFatal(stdout, stderr) {
  const all = `${stderr}\n${stdout}`;
  const m = /jmcomic\.jm_exception\.([A-Za-z_]+)/.exec(all)
    || /\b([A-Z][A-Za-z]*(?:Exception|Error))\b/.exec(all);
  if (!m) return null;
  return m[1];
}

/**
 * 把 jmcomic 的输出翻成人话。
 *
 * 失败原因千奇百怪（作品不存在 / 需要登录 / 网络连不上 / 被封 IP），
 * 全都抛给群友没意义，这里归成三类：能重试的、不用重试的、我们自己配置错的。
 */
export function explainJmFailure({ code, stdout, stderr, timedOut, fatal }) {
  const all = `${stderr}\n${stdout}`;
  if (timedOut) return '下载超时了（可能图太多或者网络慢），过会儿再试一次';
  if (/找不到下载器|ENOENT/i.test(all)) return '下载器不在（D:\\肥鱼\\tools\\jmcomic），去桌面开关那看看是不是被删了';
  // 先认异常类型，再退回关键词：作品不存在和「需要登录」的提示里都会出现「登录」二字，
  // 顺序反了会把「号打错了」误报成「要会员」。
  const kind = fatal || detectJmFatal(stdout, stderr) || '';
  if (/MissingAlbumPhoto/i.test(kind)) return '这个号没找着，确认一下是不是记错了';
  if (/NeedLogin|NeedLoginAt/i.test(kind)) return '这个本子要登录/会员才能看，我下不了';
  if (/ApiFailed|Connection|Proxy|SSL|Timeout/i.test(kind)) return '连不上禁漫的服务器（网络/代理的问题），稍后再试';
  if (/MissingAlbumPhoto|不存在|找不到该本子/i.test(all)) return '这个号没找着，确认一下是不是记错了';
  if (/ApiFailed|Connection|Max retries|ProxyError|SSLError|timed out/i.test(all)) return '连不上禁漫的服务器（网络/代理的问题），稍后再试';
  if (code === 0 && !fatal) return null;
  const tail = all.trim().split(/\r?\n/).slice(-2).join(' / ').slice(0, 160);
  return `下载失败了${tail ? `：${tail}` : ''}`;
}

/** 从 jmcomic 的 stdout 里捞作品标题（捞不到就返回 null，不猜）。 */
export function guessAlbumTitle(stdout) {
  const text = String(stdout ?? '');
  const m = /专辑(?:标题|名)[:：]\s*([^\r\n]+)/.exec(text)
    || /\btitle\s*[:：]\s*([^\r\n]+)/i.exec(text);
  if (!m) return null;
  const title = m[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 60);
  return title || null;
}

// ── 群文件空间不够时的处理 ────────────────────────────────────────────────
// QQ 群文件有 10GB 的「永久空间」，满了上传会报 `code=-403 永久空间不足`。
// 这种时候不能硬发、也不能偷偷删主人的文件——只清我们自己传过的旧本子。

/** 这句话是不是「群文件空间不够」。 */
export function isSpaceShortage(message) {
  return /永久空间不足|空间不足|no space|not enough space|insufficient/i.test(String(message ?? ''));
}

/**
 * 从我们自己传过的文件里挑出最旧的几个来清：只清到够用为止，
 * 一次最多 maxDelete 个，免得一口气把群文件删空。
 */
export function pickOldestUploads(ledger, needBytes, maxDelete = 5) {
  const list = (Array.isArray(ledger) ? ledger : [])
    .filter((item) => item && item.file_id)
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  const pick = [];
  let freed = 0;
  for (const item of list) {
    if (freed >= needBytes || pick.length >= maxDelete) break;
    pick.push(item);
    freed += Number(item.bytes) || 0;
  }
  return { pick, freed };
}

// ── 缓存与过期清理 ──────────────────────────────────────────────────────────

/**
 * 往后数 n 个**工作日**（周一到周五）。
 *
 * 为什么不用 n*24h：用户要的是「两个工作日后」，周五下的本子应该活到下周二，
 * 而不是周日半夜就被删掉。
 */
export function addBusinessDays(date, n) {
  const d = new Date(date.getTime());
  let added = 0;
  const target = Math.max(0, Number(n) || 0);
  // 兜底：极端参数（比如 n=1000）也要能停，不至于死循环
  let guard = 0;
  while (added < target && guard < 4000) {
    guard += 1;
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) added += 1;
  }
  return d;
}

/** 这一单的完成时间：优先读 `.ok` 里记的时间戳，退回目录 mtime。 */
export function readJobCreatedAt(jobDir) {
  try {
    const text = fs.readFileSync(path.join(jobDir, '.ok'), 'utf8').trim();
    const n = Number(text);
    if (Number.isFinite(n) && n > 0) return n;
  } catch {}
  try {
    return fs.statSync(jobDir).mtimeMs;
  } catch {
    return 0;
  }
}

/** 这一单能不能直接复用：有完成标记，且确实还有图。 */
export function isJobReusable(jobDir) {
  if (!fs.existsSync(path.join(jobDir, '.ok'))) return false;
  return collectImages(jobDir).length > 0;
}

/** 覆写一个文件再删（「粉碎」）。失败就退回直接删，别为了粉碎把清理卡死。 */
function shredAndRemove(file, sizeHint) {
  try {
    const size = Number(sizeHint) || fs.statSync(file).size;
    if (size > 0) {
      const chunk = crypto.randomBytes(Math.min(256 * 1024, Math.max(4096, size)));
      const fd = fs.openSync(file, 'r+');
      try {
        let written = 0;
        while (written < size) {
          const len = Math.min(chunk.length, size - written);
          fs.writeSync(fd, chunk, 0, len, written);
          written += len;
        }
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    // 覆写失败（只读/占用）也继续删，清理本身不该失败
  }
  fs.rmSync(file, { force: true });
}

function shredTree(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      shredTree(full);
    } else if (entry.isFile()) {
      shredAndRemove(full);
    }
  }
}

/**
 * 扫一遍下载目录，把超过保留期的漫画删掉。
 *
 * 只碰 outDir 下的**直接子目录**：`_opt` 这种下划线开头的是内部数据，不动。
 * 返回删了哪些、哪些失败 —— 调用方负责记日志（本模块不依赖 bridge 的 log）。
 */
export function sweepOldComics({ outDir, keepBusinessDays = 2, shred = true, now = Date.now(), log } = {}) {
  const deleted = [];
  const errors = [];
  const keep = Number(keepBusinessDays) || 0;
  if (keep <= 0) return { deleted, errors, skipped: 'keepBusinessDays<=0（永久保留）' };
  let entries;
  try {
    entries = fs.readdirSync(outDir, { withFileTypes: true });
  } catch {
    return { deleted, errors, skipped: '目录还不存在' };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const dir = path.join(outDir, entry.name);
    const createdAt = readJobCreatedAt(dir);
    if (!createdAt) continue;
    const expireAt = addBusinessDays(new Date(createdAt), keep).getTime();
    if (now < expireAt) continue;
    try {
      if (shred) shredTree(dir);
      fs.rmSync(dir, { recursive: true, force: true });
      deleted.push({ id: entry.name, createdAt, expireAt });
      log?.(`[jm] 已粉碎清理 ${entry.name}（下好于 ${new Date(createdAt).toLocaleString('zh-CN')}，保留 ${keep} 个工作日）`);
    } catch (error) {
      errors.push({ id: entry.name, error: String(error?.message ?? error) });
      log?.(`[jm] 清理 ${entry.name} 失败：${error?.message ?? error}`);
    }
  }
  return { deleted, errors };
}

/**
 * 按「下完的条数」清理：下完的漫画超过 maxAlbums 本时，删掉最旧的 pruneCount 本。
 *
 * 为什么在「按时间清理」之外还要这一条：keepBusinessDays 管的是「放久了」，
 * 一周没人要的本子才走它；可群里刷得快的时候，两天就能堆几十本。用户要的是
 * 「目录里最多留几本」，这跟时间无关，所以是独立的一条规则，两条并存。
 *
 * 只碰 outDir 的**直接子目录**：`_opt` 这种下划线开头的是每单的 option 文件，不能动。
 * 只有「下完的」才算数（有 `.ok` 且至少 1 张图）—— 正在下的、上次失败的既不计数
 * 也不删，否则一次清理能把别人正在下的任务删掉一半。
 *
 * @returns {{total:number, deleted:Array<{id:string,createdAt:number}>, errors:Array, skipped?:string}}
 */
export function enforceAlbumQuota({ outDir, maxAlbums = 5, pruneCount = 4, shred = true, protectId = null, log } = {}) {
  const deleted = [];
  const errors = [];
  const limit = Number(maxAlbums) || 0;
  if (limit <= 0) return { total: 0, deleted, errors, skipped: 'maxAlbums<=0（不启用这条规则）' };
  let entries;
  try {
    entries = fs.readdirSync(outDir, { withFileTypes: true });
  } catch {
    return { total: 0, deleted, errors, skipped: '目录还不存在' };
  }
  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    if (typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) continue;
    const dir = path.join(outDir, entry.name);
    // 只认「下完的」：没 .ok 的是下载中或上次失败，不计数也不删
    if (!fs.existsSync(path.join(dir, '.ok'))) continue;
    let images = 0;
    try {
      images = collectImages(dir).length;
    } catch {
      images = 0;
    }
    if (images < 1) continue;
    jobs.push({ id: entry.name, dir, createdAt: readJobCreatedAt(dir) });
  }
  const total = jobs.length;
  if (total <= limit) return { total, deleted, errors, skipped: '未超限' };
  // 最旧在前（readJobCreatedAt 优先读 .ok 里的完成时间戳）
  jobs.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
  // 至少留 1 本；保护 protectId（刚下完、正要发的那本）
  const want = Math.min(Math.max(1, Number(pruneCount) || 1), total - 1);
  let removed = 0;
  for (const job of jobs) {
    if (removed >= want) break;
    if (protectId && String(job.id) === String(protectId)) continue;
    try {
      if (shred) shredTree(job.dir);
      fs.rmSync(job.dir, { recursive: true, force: true });
      deleted.push({ id: job.id, createdAt: job.createdAt });
      removed += 1;
      log?.(`[jm] 配额清理：删除 ${job.id}`);
    } catch (error) {
      // 单本失败不中断整批：有文件被占用也要把其余该删的删掉
      errors.push({ id: job.id, error: String(error?.message ?? error) });
      log?.(`[jm] 配额清理：删 ${job.id} 失败：${error?.message ?? error}`);
    }
  }
  return { total, deleted, errors };
}

/**
 * 把图片按「章节」和「单卷大小」分成多卷，供大本子分卷发。
 * - 优先整章进同一卷；
 * - 单章超过上限时按页数切；
 * - 所有图片都算进估算（JPEG 原样塞进 PDF，体积基本就是图片体积之和）。
 */
export function chunkImagesForVolumes(images, maxBytes = 90 * 1024 * 1024) {
  const list = Array.isArray(images) ? images : [];
  const fileSize = (it) => {
    try { return fs.statSync(it.file ?? it).size; } catch { return 0; }
  };
  const estOf = (arr) => arr.reduce((s, it) => s + fileSize(it) * 1.02 + 4096, 0);
  const groups = new Map();
  for (const it of list) {
    const rel = String(it.rel ?? it.file ?? '');
    const key = rel.includes('/') ? rel.split('/')[0] : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const volumes = [];
  let cur = [];
  let curBytes = 0;
  for (const [, group] of groups) {
    const gBytes = estOf(group);
    if (gBytes > maxBytes) {
      if (cur.length) { volumes.push(cur); cur = []; curBytes = 0; }
      let part = [];
      let partBytes = 0;
      for (const it of group) {
        const n = fileSize(it) * 1.02 + 4096;
        if (part.length && partBytes + n > maxBytes) { volumes.push(part); part = []; partBytes = 0; }
        part.push(it);
        partBytes += n;
      }
      if (part.length) volumes.push(part);
    } else {
      if (cur.length && curBytes + gBytes > maxBytes) { volumes.push(cur); cur = []; curBytes = 0; }
      cur.push(...group);
      curBytes += gBytes;
    }
  }
  if (cur.length) volumes.push(cur);
  return volumes;
}