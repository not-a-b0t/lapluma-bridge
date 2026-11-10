#!/usr/bin/env node
// sync-dsh-url.mjs — 启动前自动对齐 DSH Web 端口。
//
// 为什么需要：DSH 桌面版每次启动会随机挑一个本地端口（昨天 3282、今天 6792），
// 而 qq-bridge 的 config.json 里 dsh.baseUrl 是写死的。DSH 一重启，桥接就连不上，
// 表现是「SnowLuma 已连接」但 `DSH 不可用`，QQ 上完全没反应。
//
// 做法：从 netstat 里取本地 LISTENING 端口，逐个探测，命中 DSH 的鉴权指纹
// （401 + "dsh web authentication required"）就认定是 DSH 的 Web 端口，
// 与 config.json 不一致时写回。找不到就保持原样并打印警告（不阻塞启动）。
//
// 用法：node scripts/sync-dsh-url.mjs [--quiet] [--dry-run]
// 退出码：0 = 无需改动/已同步；1 = 找不到 DSH（config 未改）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG = path.join(ROOT, 'config.json');

const argv = process.argv.slice(2);
const QUIET = argv.includes('--quiet');
const DRY = argv.includes('--dry-run');
const log = (...a) => { if (!QUIET) console.log('[sync-dsh-url]', ...a); };

const MARKER = 'dsh web authentication required';

// 反向隧道端口段（19880-19899）：这些是 sshd -R 转发的对端服务，
// 其中 19885 指向另一台机器上的 DSH，也会返回同样的 401 指纹。
// 本机 DSH 永远不会监听这一段，必须排除，否则 DSH 重启窗口内会被误判写回。
const TUNNEL_PORT_MIN = 19880;
const TUNNEL_PORT_MAX = 19899;
const isTunnelPort = (p) => p >= TUNNEL_PORT_MIN && p <= TUNNEL_PORT_MAX;

function listeningPorts() {
  const ports = new Set();
  let out = '';
  try {
    out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 8000 });
  } catch {
    return [];
  }
  for (const line of out.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line)) continue;
    const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING/i.exec(line);
    if (!m) continue;
    const host = m[1];
    const port = Number(m[2]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
    // 只看本机回环/通配绑定，避免探测到外部服务
    if (!(host === '127.0.0.1' || host === '0.0.0.0' || host === '::' || host === '[::]' || host === '::1' || host === '[::1]')) continue;
    ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

async function looksLikeDsh(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(700),
    });
    if (res.status !== 401) return false;
    const text = await res.text();
    return text.includes(MARKER);
  } catch {
    return false;
  }
}

function readConfig() {
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
}

function writeConfig(cfg) {
  fs.writeFileSync(CONFIG, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

async function main() {
  const cfg = readConfig();
  const current = String(cfg?.dsh?.baseUrl ?? '');
  const currentPort = Number(new URL(current || 'http://127.0.0.1:0').port) || 0;

  // 当前地址还通就不用扫了（省时间，也避免误判）
  if (currentPort && await looksLikeDsh(currentPort)) {
    log(`DSH 仍在 ${currentPort}，无需改动`);
    return 0;
  }

  const ports = listeningPorts().filter((p) => p !== currentPort && !isTunnelPort(p));
  const found = [];
  const BATCH = 8;
  for (let i = 0; i < ports.length; i += BATCH) {
    const slice = ports.slice(i, i + BATCH);
    const hits = await Promise.all(slice.map(async (p) => ((await looksLikeDsh(p)) ? p : null)));
    for (const h of hits) if (h) found.push(h);
  }

  if (found.length === 0) {
    console.error(`[sync-dsh-url] 没找到 DSH 的 Web 端口（探测了 ${ports.length} 个本地监听端口）。DSH 可能没在运行；config.json 保持 ${current || '(空)'}。`);
    return 1;
  }
  if (found.length > 1) log(`发现多个候选端口 ${found.join(', ')}，取第一个`);
  const port = found[0];
  const next = `http://127.0.0.1:${port}`;
  if (next === current) {
    log(`DSH 端口 ${port}，与配置一致`);
    return 0;
  }

  if (DRY) {
    log(`[dry-run] 会把 dsh.baseUrl ${current || '(空)'} -> ${next}`);
    return 0;
  }
  cfg.dsh = { ...(cfg.dsh ?? {}), baseUrl: next };
  writeConfig(cfg);
  log(`dsh.baseUrl: ${current || '(空)'} -> ${next}（已写回 config.json）`);
  return 0;
}

main().then((code) => process.exit(code)).catch((error) => {
  console.error('[sync-dsh-url] 失败：', error?.message ?? error);
  process.exit(1);
});
