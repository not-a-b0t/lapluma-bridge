#!/usr/bin/env node
// 服务器部署前自检（只读、不联网写、不启动桥接）。
//
// 为什么需要：桥接在服务器上最常见的启动失败不是代码错，而是**部署前提没对齐**：
//   · 配置/数据目录没设对（容器或 systemd 里读到了仓库里的空配置）；
//   · state 目录不可写或权限过宽（令牌与聊天记录会被同机其他用户读到）；
//   · SnowLuma 在另一台 Windows 机器上，却还开着端点自愈（读本地安装目录必然失败）；
//   · DSH / SnowLuma 端口不通，或 console 端口配错。
// 这个脚本把这些前提在启动前逐条问一遍；**不打印任何令牌**。
//
// 用法：
//   node scripts/preflight-server.mjs [--json] [--allow-missing-upstream]
// 退出码：0 = 必需项通过（可能有警告）；1 = 必需项失败；2 = 用法错误。
// 说明：DSH / SnowLuma 连通性只做 TCP/HTTP 探测，失败默认只算警告（桥接自己会重试）；
//       加 --allow-missing-upstream 时连警告也跳过，便于在别的机器上预检配置。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const allowMissingUpstream = argv.includes('--allow-missing-upstream');
const unknown = argv.filter((a) => !['--json', '--allow-missing-upstream'].includes(a));
if (unknown.length) {
  console.error(`未知参数：${unknown.join(' ')}\n用法：node scripts/preflight-server.mjs [--json] [--allow-missing-upstream]`);
  process.exit(2);
}

const env = process.env;
const results = [];
function record(level, name, detail = '') {
  results.push({ level, name, detail });
  if (!asJson) {
    const icon = level === 'fail' ? '❌' : level === 'warn' ? '⚠️ ' : '✅';
    console.log(`${icon} ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
const ok = (name, detail) => record('ok', name, detail);
const warn = (name, detail) => record('warn', name, detail);
const fail = (name, detail) => record('fail', name, detail);

const configFile = env.QQ_BRIDGE_CONFIG
  ? path.resolve(ROOT, env.QQ_BRIDGE_CONFIG)
  : path.join(ROOT, 'config.json');
const stateDir = env.QQ_BRIDGE_STATE_DIR
  ? path.resolve(ROOT, env.QQ_BRIDGE_STATE_DIR)
  : path.join(ROOT, 'state');

function readJson(file) {
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return JSON.parse(text);
}
function tcpReachable(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      resolve({ ok: false, detail: 'URL 无法解析' });
      return;
    }
    const port = Number(target.port) || (target.protocol === 'wss:' || target.protocol === 'https:' ? 443 : 80);
    const socket = net.connect({ host: target.hostname, port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done({ ok: false, detail: `${target.hostname}:${port} 连接超时` }));
    socket.once('connect', () => done({ ok: true, detail: `${target.hostname}:${port} 可连接` }));
    socket.once('error', (error) => done({ ok: false, detail: `${target.hostname}:${port} 连接失败（${error.code || error.message}）` }));
  });
}
async function httpReachable(url, timeoutMs = 2500) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { ok: true, detail: `HTTP ${res.status}（DSH 返回 401 属于正常：需要鉴权）` };
  } catch (error) {
    return { ok: false, detail: `不可达：${error?.message ?? error}` };
  }
}

// ── 1. 运行时 ──────────────────────────────────────────────────────────────
const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 13)) ok('Node.js 版本', `v${process.versions.node}（需要 ≥ 22.13）`);
else fail('Node.js 版本', `v${process.versions.node}；需要 ≥ 22.13`);

if (fs.existsSync(path.join(ROOT, 'node_modules'))) ok('依赖已安装', path.join(ROOT, 'node_modules'));
else fail('依赖未安装', '先运行 npm ci（或 pnpm install）');

// ── 2. 配置与数据目录 ──────────────────────────────────────────────────────
let cfg = null;
if (!fs.existsSync(configFile)) {
  fail('配置文件存在', `${configFile} 不存在；从 config.example.json 复制后修改`);
} else {
  try {
    cfg = readJson(configFile);
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('顶层不是对象');
    ok('配置文件可解析', configFile);
  } catch (error) {
    fail('配置文件可解析', `${configFile}：${error?.message ?? error}`);
  }
}

if (!fs.existsSync(stateDir)) {
  warn('state 目录尚未创建', `${stateDir}；首次启动时桥接会创建并收紧权限（0700）`);
} else {
  try {
    const probe = path.join(stateDir, `.preflight-${process.pid}`);
    fs.writeFileSync(probe, 'x', { mode: 0o600 });
    fs.unlinkSync(probe);
    ok('state 目录可写', stateDir);
  } catch (error) {
    fail('state 目录可写', `${stateDir}：${error?.message ?? error}`);
  }
  if (process.platform !== 'win32') {
    const mode = fs.statSync(stateDir).mode & 0o777;
    if ((mode & 0o077) === 0) ok('state 目录权限', `0${mode.toString(8)}（仅属主）`);
    else warn('state 目录权限偏宽', `0${mode.toString(8)}；应 chmod 700 "${stateDir}"（里面有聊天记录与令牌）`);
  }
}
if (process.platform !== 'win32' && fs.existsSync(configFile)) {
  const mode = fs.statSync(configFile).mode & 0o777;
  if ((mode & 0o077) === 0) ok('配置文件权限', `0${mode.toString(8)}（仅属主）`);
  else warn('配置文件权限偏宽', `0${mode.toString(8)}；应 chmod 600 "${configFile}"（里面有 SnowLuma accessToken）`);
}

// ── 3. 配置项一致性 ────────────────────────────────────────────────────────
if (cfg) {
  const port = Number(cfg.consolePort ?? 3100);
  if (Number.isInteger(port) && port > 0 && port < 65536) ok('控制台端口', `${port}（只绑定 127.0.0.1，远程请用 SSH 隧道）`);
  else fail('控制台端口非法', `consolePort=${JSON.stringify(cfg.consolePort)}`);

  const hasAllow = (cfg.allow?.private?.length ?? 0) + (cfg.allow?.groups?.length ?? 0) > 0;
  if (!hasAllow && cfg.allowAllWhenEmpty !== true) warn('白名单为空', '当前配置不会响应任何 QQ 消息（fail-closed）；在 config.json 填 allow.private / allow.groups');
  else if (!hasAllow && cfg.allowAllWhenEmpty === true) warn('白名单为空且全部放行', 'allowAllWhenEmpty=true 等于把账号交给模型；建议填白名单');

  const token = String(cfg.consoleToken ?? '').trim();
  const tokenFile = path.join(stateDir, 'console-token');
  if (token) ok('控制台令牌', '控制台令牌已在 config.json 配置');
  else if (fs.existsSync(tokenFile)) ok('控制台令牌', `使用 ${tokenFile} 里的自动生成令牌`);
  else warn('控制台令牌', '尚未生成；首次启动会自动生成并打印前 6 位（完整值在 state/console-token）');

  let base = null;
  try { base = new URL(String(cfg.dsh?.baseUrl ?? '')); } catch {}
  if (!base) fail('dsh.baseUrl', '为空或不是合法 URL');
  else {
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(base.hostname.toLowerCase());
    if (!loopback && cfg.dsh?.allowRemote !== true) warn('dsh.baseUrl 非本机', '需要 dsh.allowRemote: true；否则桥接会拒绝发送启动凭据');
    else ok('dsh.baseUrl', cfg.dsh.baseUrl);
  }

  // SnowLuma 在另一台机器上是常态：这时端点自愈必须关掉，否则它会去读**本机**的 SnowLuma 安装目录。
  let wsHost = '';
  try { wsHost = new URL(String(cfg.snowluma?.wsUrl ?? '')).hostname.toLowerCase(); } catch {}
  const remoteSnowluma = wsHost && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(wsHost);
  if (remoteSnowluma && cfg.snowluma?.followDiscoveredEndpoint !== false) {
    warn('SnowLuma 端点自愈', 'snowluma.wsUrl 指向远端，但 followDiscoveredEndpoint 未关闭；请设 snowluma.followDiscoveredEndpoint=false');
  }
  if (cfg.snowluma?.homeDir && !fs.existsSync(cfg.snowluma.homeDir)) {
    warn('snowluma.homeDir', `${cfg.snowluma.homeDir} 不存在；令牌/端点自愈会失败`);
  }
}

// ── 4. 上游连通性（只探测，不改变任何状态） ────────────────────────────────
if (cfg && !allowMissingUpstream) {
  if (cfg.dsh?.baseUrl) {
    const r = await httpReachable(cfg.dsh.baseUrl);
    if (r.ok) ok('DSH 可达', r.detail); else warn('DSH 暂不可达', `${cfg.dsh.baseUrl}：${r.detail}（桥接会每 5 秒重试）`);
  }
  for (const [label, url] of [['SnowLuma WS', cfg.snowluma?.wsUrl], ['SnowLuma HTTP', cfg.snowluma?.httpUrl]]) {
    if (!url) { warn(label, '未配置'); continue; }
    const r = await tcpReachable(url);
    if (r.ok) ok(`${label} 可达`, r.detail); else warn(`${label} 暂不可达`, r.detail);
  }
}

// ── 5. 可选能力 ────────────────────────────────────────────────────────────
const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 5000 });
if (ffmpeg.status === 0) ok('ffmpeg 可用', (ffmpeg.stdout ?? '').split('\n')[0]);
else warn('ffmpeg 不可用', '语音发送的音量处理、视频生成会不可用；需要时安装 ffmpeg 并设置 FFMPEG_PATH');

const fails = results.filter((r) => r.level === 'fail');
const warns = results.filter((r) => r.level === 'warn');
if (asJson) {
  console.log(JSON.stringify({ config: configFile, stateDir, results, failures: fails.length, warnings: warns.length }, null, 2));
} else {
  console.log(`\n预检结果：${results.length - fails.length - warns.length} 项通过，${warns.length} 项警告，${fails.length} 项失败`);
  if (warns.length) console.log('警告不阻断启动，但建议在处理完后再上线。');
}
process.exitCode = fails.length ? 1 : 0;
