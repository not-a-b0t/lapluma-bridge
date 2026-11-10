// GPT-SoVITS（GSV）语音合成客户端 —— 把一段文字变成 QQ 能发的音频字节。
//
// 链路：AI 调用 qq_send_voice(text=...) → 本模块 POST 到 GSV 的 api_v2.py（默认 9880）
//       → 拿到 wav 字节 → 桥接写临时文件 → 复用现成的 record 段发送链路（网关转 SILK）。
//
// 设计约束（与 voice-core.js 一致）：
//   - 纯工具，不读 config 单例。调用方把配置传进来，便于测试与独立工具复用。
//   - 不写 stdout、不 spawn 管道进程：Windows 受限沙箱下 stdio:pipe 会 EPERM，
//     所以自动拉起 GSV 时用「日志重定向到文件 + stdio:ignore」。
//   - 一切错误都转成**人能看懂的中文**：这些消息会经 MCP 工具回给模型，再由模型转述给群友。
//     GSV 自己的英文栈（torch / ffmpeg 报错）只截取最后一行，不做展示。

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** socialV2.gsv 的默认值。enabled 默认 false：没装 GSV / 没配参考音频时不该静默失败。 */
export const GSV_DEFAULTS = {
  enabled: false,
  // api_v2.py 的地址（不是 webui 的 9874）。可以指向另一台机器（远程部署见 docs/guides/GSV-VOICE.md）。
  apiUrl: 'http://127.0.0.1:9880',
  // 远端 GSV 前面挂了反代/网关需要鉴权时填：会以 Authorization: Bearer <key> 发出。
  apiKey: '',
  // 参考音频/权重路径算谁的：auto（按 apiUrl 判断）| true（在对面机器上）| false（在本机）。
  // 端口转发（frp 等）把远端映射到 127.0.0.1 时，自动判断会误判成本地，必须显式写 true。
  remote: 'auto',
  // 接口没起来时自动拉起 api_v2.py。三个路径都填了才会真的拉起。
  autoStart: true,
  pythonPath: '',
  apiScript: '',
  rootDir: '',
  // 追加的启动参数（空格分隔，例如 "-c GPT_SoVITS/configs/tts_infer.yaml"）。
  startArgs: '',
  startTimeoutMs: 180_000,
  // 参考音频 + 逐字台词：零样本克隆的音色来源。
  refAudioPath: '',
  refText: '',
  refLang: 'zh',
  // 要念的文字按什么语言合成。auto = 交给 GSV 自己判断。
  textLang: 'auto',
  // 可选：训练好的权重（不填就走底模 + 参考音频的零样本克隆）。
  gptWeights: '',
  sovitsWeights: '',
  // 超过这个字数就不合成（语音条太长没人听，也拖慢回复）。
  maxChars: 60,
  // 单次合成超时。首次要加载模型，40 秒起步，给足余量。
  timeoutMs: 120_000,
  // 语速 / 采样参数：非必要不要动。
  speedFactor: 1.0,
  temperature: 1.0,
  textSplitMethod: 'cut5'
};

const LANG_CHOICES = new Set(['auto', 'zh', 'en', 'ja', 'ko', 'yue']);
/** 能直接喂给 GSV 的参考音频扩展名（GSV 内部用 ffmpeg 读，常见格式都行）。 */
const REF_AUDIO_EXTS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.aac', '.opus']);

function str(v, fallback = '') {
  const s = String(v ?? '').trim();
  return s || fallback;
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 归一化 socialV2.gsv：补默认值、裁剪非法值。
 * 这里**不抛错**——配置半填（比如只开了 enabled 没填参考音频）时应当能启动桥接，
 * 由调用时的 assertReady() 给出可读错误。
 */
export function resolveGsvConfig(raw = {}) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const apiUrl = str(src.apiUrl, GSV_DEFAULTS.apiUrl).replace(/\/+$/, '');
  const refLang = str(src.refLang, GSV_DEFAULTS.refLang).toLowerCase();
  const textLang = str(src.textLang, GSV_DEFAULTS.textLang).toLowerCase();
  return {
    enabled: src.enabled === true,
    apiUrl,
    apiKey: str(src.apiKey),
    remote: src.remote ?? GSV_DEFAULTS.remote,
    autoStart: src.autoStart !== false,
    pythonPath: str(src.pythonPath),
    apiScript: str(src.apiScript),
    rootDir: str(src.rootDir),
    startArgs: str(src.startArgs),
    startTimeoutMs: Math.max(5_000, num(src.startTimeoutMs, GSV_DEFAULTS.startTimeoutMs)),
    refAudioPath: str(src.refAudioPath),
    refText: str(src.refText),
    refLang: LANG_CHOICES.has(refLang) ? refLang : 'zh',
    textLang: LANG_CHOICES.has(textLang) ? textLang : 'auto',
    gptWeights: str(src.gptWeights),
    sovitsWeights: str(src.sovitsWeights),
    maxChars: Math.max(0, num(src.maxChars, GSV_DEFAULTS.maxChars)),
    timeoutMs: Math.max(5_000, num(src.timeoutMs, GSV_DEFAULTS.timeoutMs)),
    speedFactor: Math.min(2, Math.max(0.5, num(src.speedFactor, GSV_DEFAULTS.speedFactor))),
    temperature: Math.min(2, Math.max(0.1, num(src.temperature, GSV_DEFAULTS.temperature))),
    textSplitMethod: str(src.textSplitMethod, GSV_DEFAULTS.textSplitMethod)
  };
}

/** 把 apiUrl 拆成 { protocol, host, port, base }。host 为 IPv6 时由 URL 自动加方括号。 */
export function parseApiUrl(apiUrl) {
  let u;
  try {
    u = new URL(str(apiUrl, GSV_DEFAULTS.apiUrl));
  } catch {
    throw new Error(`GPT-SoVITS 地址不是合法 URL：${apiUrl}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`GPT-SoVITS 地址必须是 http:// 或 https://（当前 ${u.protocol}）`);
  }
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  return { protocol: u.protocol, host: u.hostname, port, base: u.origin + u.pathname.replace(/\/+$/, '') };
}

/** TCP 探活：只判断「端口有没有人听」，不发 HTTP 请求（api_v2 的 GET / 不一定有路由）。 */
export function probeServer({ host, port, timeoutMs = 1200 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      resolve(ok);
    };
    const socket = net.connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function tailLine(text, maxLen = 300) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines.length ? lines[lines.length - 1] : '';
  return last.length > maxLen ? last.slice(-maxLen) : last;
}

/** 从 GSV 的错误响应里挖出最有信息量的一行。 */
function describeGsError(status, bodyText) {
  let msg = '';
  try {
    const j = JSON.parse(bodyText);
    msg = j.message || j.detail || j.error || j.msg || '';
    if (typeof msg !== 'string') msg = JSON.stringify(msg);
  } catch {
    msg = tailLine(bodyText);
  }
  if (!msg) msg = tailLine(bodyText);
  if (/ref_audio_path is required/i.test(msg)) {
    return `GSV 拒绝合成：ref_audio_path is required（参考音频路径 GSV 读不到；请填绝对路径并确认文件存在）`;
  }
  return `GSV 合成失败（HTTP ${status}）${msg ? `：${msg}` : ''}`;
}

/** 判断 apiUrl 是否指向别的机器（非本机回环）。远程时参考音频/权重路径属于**那台机器**。 */
export function isRemoteApi(apiUrl) {
  try {
    const { host } = parseApiUrl(apiUrl);
    return !['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'].includes(String(host).toLowerCase());
  } catch {
    return true;
  }
}

/**
 * 这台机器要不要把参考音频/权重路径当成「远端路径」。
 *
 * 默认按 apiUrl 自动判断；但端口转发（frp / ngrok / cloudflared）会把远端服务映射到
 * 127.0.0.1，这时自动判断得出的是"本地"，而文件其实在对面机器上。所以给一个显式开关：
 * socialV2.gsv.remote = auto | true | false。
 */
export function treatsPathsAsRemote(cfg) {
  const v = cfg?.remote;
  const norm = typeof v === 'string' ? v.trim().toLowerCase() : v;
  if (norm === true || norm === 'true' || norm === 'yes' || norm === 'remote') return true;
  if (norm === false || norm === 'false' || norm === 'no' || norm === 'local') return false;
  return isRemoteApi(cfg?.apiUrl);
}

/**
 * 合成前的本地校验：开了开关、参考音频存在、参考文本没漏。
 * 单独导出是为了让 status 接口和 dry-run 复用同一套判断。
 *
 * 远程部署（apiUrl 指向另一台机器）时**不能**在本机 stat 参考音频：那份文件在 GSV 那台机器上，
 * 本机只负责把路径原样传过去。
 */
export function assertReady(cfg, { checkRefAudio = true } = {}) {
  if (!cfg?.enabled) throw new Error('GPT-SoVITS 语音合成未启用（socialV2.gsv.enabled=false）');
  parseApiUrl(cfg.apiUrl);
  const remote = treatsPathsAsRemote(cfg);
  if (!checkRefAudio) return;
  if (!cfg.refAudioPath) {
    throw new Error('还没配置参考音频（socialV2.gsv.refAudioPath）：GPT-SoVITS 需要一段 3~10 秒的干净人声来做音色克隆');
  }
  if (!remote) {
    const abs = path.resolve(cfg.refAudioPath);
    let st = null;
    try { st = fs.statSync(abs); } catch {}
    if (!st?.isFile()) throw new Error(`参考音频文件不存在：${abs}`);
    if (!REF_AUDIO_EXTS.has(path.extname(abs).toLowerCase())) {
      throw new Error(`参考音频格式不支持：${path.extname(abs)}（支持 ${[...REF_AUDIO_EXTS].join(' / ')}）`);
    }
  } else if (!REF_AUDIO_EXTS.has(path.extname(cfg.refAudioPath).toLowerCase()) && !path.extname(cfg.refAudioPath)) {
    throw new Error('参考音频路径没写扩展名：远程 GSV 需要完整文件名（如 /data/voice/ref.wav）');
  }
  if (!cfg.refText) {
    throw new Error('还没配置参考文本（socialV2.gsv.refText）：必须是参考音频里那句话的逐字台词，一个字都不能差');
  }
}

/** 文本 → api_v2 的 /tts 请求体。导出给测试与 dry-run 复用。 */
export function buildTtsPayload(text, cfg) {
  const say = str(text);
  if (!say) throw new Error('要合成的文字为空');
  // 远程部署时路径是那台机器的（可能是 Linux 的 /data/...），不能再套本机的 path.resolve。
  const refAudio = treatsPathsAsRemote(cfg) ? str(cfg.refAudioPath) : path.resolve(cfg.refAudioPath);
  return {
    text: say,
    text_lang: cfg.textLang || 'auto',
    ref_audio_path: refAudio,
    prompt_text: cfg.refText,
    prompt_lang: cfg.refLang || 'zh',
    text_split_method: cfg.textSplitMethod || 'cut5',
    batch_size: 1,
    speed_factor: cfg.speedFactor ?? 1,
    temperature: cfg.temperature ?? 1,
    media_type: 'wav',
    streaming_mode: false
  };
}

// 进程内只拉起一个 GSV 子进程；测试里可用 stopSpawnedServer() 清掉。
let spawned = null;
let spawnedLogFd = null;

function gsvLogPath(cfg) {
  const dir = cfg.rootDir ? path.resolve(cfg.rootDir) : path.join(process.cwd(), 'state');
  return path.join(dir, 'api-server.log');
}

/**
 * 确保 api_v2.py 在监听：
 *   1) 已在跑 → 直接返回；
 *   2) 没在跑且 autoStart → 用配置的 python + api_v2.py 拉起，并等端口就绪；
 *   3) 否则抛出可读错误（不静默降级，免得"发文字却不说是为什么"）。
 */
export async function ensureServerReady({ cfg, log = () => {} } = {}) {
  const { host, port } = parseApiUrl(cfg.apiUrl);
  if (await probeServer({ host, port })) return { started: false, ready: true };

  // 远端服务怎么可能在本机拉起？直接说清楚，别让 autoStart 产生"我帮你启动了"的错觉。
  if (isRemoteApi(cfg.apiUrl)) {
    throw new Error(`连不上远端 GPT-SoVITS（${cfg.apiUrl}）：端口没通。请确认那台机器上 api_v2.py 正在运行、且用 -a 0.0.0.0 监听；再检查防火墙/安全组与网络（推荐 Tailscale 组网）`);
  }

  if (!cfg.autoStart) {
    throw new Error(`GPT-SoVITS 接口没在运行（${cfg.apiUrl}），且「接口没运行时自动启动」是关闭的。请先手动启动 api_v2.py，或在 socialV2.gsv 里填好 pythonPath / apiScript / rootDir`);
  }
  const missing = [];
  if (!cfg.pythonPath) missing.push('pythonPath');
  if (!cfg.apiScript) missing.push('apiScript');
  if (!cfg.rootDir) missing.push('rootDir');
  if (missing.length) {
    throw new Error(`GPT-SoVITS 接口没在运行（${cfg.apiUrl}），自动启动还缺配置：${missing.join(' / ')}。填好后会自动拉起，或手动运行 api_v2.py`);
  }
  for (const p of [cfg.pythonPath, cfg.apiScript]) {
    if (!fs.existsSync(p)) throw new Error(`自动启动失败：文件不存在 ${p}`);
  }
  if (spawned && !spawned.killed) {
    log(`[gsv] 已有一个合成进程（pid=${spawned.pid}），等待端口就绪…`);
  } else {
    const args = [cfg.apiScript, '-a', host, '-p', String(port)];
    if (cfg.startArgs) args.push(...cfg.startArgs.match(/"[^"]*"|\S+/g).map((s) => s.replace(/^"|"$/g, '')));
    try {
      const logFile = gsvLogPath(cfg);
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      spawnedLogFd = fs.openSync(logFile, 'a');
      // detached：桥接重启/退出时不连带杀掉合成进程（模型加载一次很贵）。
      // stdio 全部重定向：Windows 受限沙箱里 stdio:pipe 会 EPERM，而 ignore/文件描述符是允许的。
      spawned = spawn(cfg.pythonPath, args, {
        cwd: path.resolve(cfg.rootDir),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', spawnedLogFd, spawnedLogFd]
      });
      spawned.once('error', (error) => log(`[gsv] 启动失败：${error?.message ?? error}`));
      spawned.once('exit', (code, signal) => {
        log(`[gsv] 合成进程退出（code=${code ?? '?'}${signal ? `, signal=${signal}` : ''}）`);
        spawned = null;
      });
      spawned.unref?.();
      log(`[gsv] 已拉起 api_v2.py（pid=${spawned.pid}，端口 ${port}），日志：${logFile}`);
    } catch (error) {
      throw new Error(`自动启动 GPT-SoVITS 失败：${error?.message ?? error}`);
    }
  }

  const deadline = Date.now() + cfg.startTimeoutMs;
  while (Date.now() < deadline) {
    if (await probeServer({ host, port, timeoutMs: 800 })) {
      // 端口通了不等于模型加载完，再给一小段缓冲，避免首个请求在加载中途被拒。
      await new Promise((r) => setTimeout(r, 1200));
      return { started: true, ready: true };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`等了 ${Math.round(cfg.startTimeoutMs / 1000)} 秒，GPT-SoVITS 接口（${cfg.apiUrl}）还是没起来。看日志：${gsvLogPath(cfg)}；先手动确认 api_v2.py 能跑起来（显卡驱动 / 依赖）`);
}

/** 测试与热重启用：停掉本进程拉起的合成子进程。 */
export function stopSpawnedServer() {
  if (spawned && !spawned.killed) {
    try { process.kill(spawned.pid); } catch {}
  }
  spawned = null;
  if (spawnedLogFd != null) {
    try { fs.closeSync(spawnedLogFd); } catch {}
    spawnedLogFd = null;
  }
}

// 权重只需设置一次；记住已经设置过的路径，避免每次合成都打一次 /set_* 接口。
const weightsApplied = new Set();

/** 统一的请求头：远端反代需要鉴权时带 Bearer（api_v2 自己没有鉴权）。 */
function authHeaders(cfg, extra = {}) {
  return cfg.apiKey ? { ...extra, authorization: `Bearer ${cfg.apiKey}` } : extra;
}

async function applyWeights(cfg, fetchImpl, signal) {
  const { base } = parseApiUrl(cfg.apiUrl);
  const remote = treatsPathsAsRemote(cfg);
  const jobs = [
    ['/set_gpt_weights', cfg.gptWeights, 'GPT 权重'],
    ['/set_sovits_weights', cfg.sovitsWeights, 'SoVITS 权重']
  ];
  for (const [route, file, label] of jobs) {
    if (!file) continue;
    // 远程部署时权重文件在那台机器上，本机只传路径、不做存在性检查。
    const abs = remote ? str(file) : path.resolve(file);
    const key = `${route}:${abs}`;
    if (weightsApplied.has(key)) continue;
    if (!remote && !fs.existsSync(abs)) throw new Error(`${label}文件不存在：${abs}`);
    const res = await fetchImpl(`${base}${route}?weights_path=${encodeURIComponent(abs)}`, { method: 'GET', headers: authHeaders(cfg), signal });
    if (!res.ok) throw new Error(`切换${label}失败（HTTP ${res.status}）：${tailLine(await res.text())}`);
    weightsApplied.add(key);
  }
}

/**
 * 合成一段语音，返回 { buffer, contentType, bytes, elapsedMs, text }。
 * 不碰文件系统（临时文件由调用方决定放哪、什么时候删）。
 */
export async function synthesizeSpeech({ text, cfg, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  assertReady(cfg);
  const say = str(text);
  if (cfg.maxChars > 0 && say.length > cfg.maxChars) {
    throw new Error(`文字 ${say.length} 字，超过上限 ${cfg.maxChars} 字（socialV2.gsv.maxChars）；请缩短，或改发文字`);
  }
  await ensureServerReady({ cfg, log });
  const { base } = parseApiUrl(cfg.apiUrl);
  const startedAt = Date.now();
  const signal = AbortSignal.timeout(cfg.timeoutMs);
  await applyWeights(cfg, fetchImpl, signal);

  let res;
  try {
    res = await fetchImpl(`${base}/tts`, {
      method: 'POST',
      headers: authHeaders(cfg, { 'content-type': 'application/json' }),
      body: JSON.stringify(buildTtsPayload(say, cfg)),
      signal
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') throw new Error(`GPT-SoVITS 合成超时（${Math.round(cfg.timeoutMs / 1000)} 秒）：首次加载模型会比较慢，可调大 socialV2.gsv.timeoutMs`);
    throw new Error(`连不上 GPT-SoVITS（${cfg.apiUrl}）：${error?.message ?? error}`);
  }

  const contentType = String(res.headers.get('content-type') ?? '');
  if (!res.ok) throw new Error(describeGsError(res.status, await res.text()));
  if (contentType.includes('application/json')) {
    // 200 但返回 JSON，通常是 GSV 内部的业务错误。
    throw new Error(describeGsError(res.status, await res.text()));
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error('GPT-SoVITS 返回了空音频');
  // wav/mp3/ogg 的首字节特征：拿到 JSON 或 HTML 说明服务端没真的在合成。
  const head = buffer.subarray(0, 4).toString('latin1');
  const looksAudio = head === 'RIFF' || head.startsWith('ID3') || head.startsWith('OggS') || head.startsWith('fLaC') || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  if (!looksAudio && !contentType.startsWith('audio/')) {
    throw new Error(`GPT-SoVITS 返回的不是音频（content-type=${contentType || '空'}）：${buffer.subarray(0, 120).toString('utf8')}`);
  }
  return { buffer, contentType, bytes: buffer.length, elapsedMs: Date.now() - startedAt, text: say };
}

/** 给控制台/诊断看的状态快照（不抛错）。 */
export async function gsvStatus({ cfg, modelLoadedHint = true } = {}) {
  const out = {
    enabled: cfg.enabled,
    apiUrl: cfg.apiUrl,
    remote: treatsPathsAsRemote(cfg),
    hasApiKey: Boolean(cfg.apiKey),
    autoStart: cfg.autoStart,
    maxChars: cfg.maxChars,
    refAudioPath: cfg.refAudioPath || null,
    refTextLength: cfg.refText ? cfg.refText.length : 0,
    ready: false,
    problems: []
  };
  try {
    const { host, port } = parseApiUrl(cfg.apiUrl);
    out.ready = await probeServer({ host, port });
    if (!out.ready) {
      out.problems.push(out.remote
        ? '连不上远端 GSV（端口不通）：确认那台机器 api_v2.py 在跑、用 -a 0.0.0.0 监听，并检查防火墙/网络'
        : '接口没在运行（端口未监听）');
    }
  } catch (error) {
    out.problems.push(error?.message ?? String(error));
  }
  try {
    assertReady(cfg);
  } catch (error) {
    out.problems.push(error?.message ?? String(error));
  }
  if (!modelLoadedHint) out.problems = out.problems.filter((p) => !p.includes('timeout'));
  return out;
}
