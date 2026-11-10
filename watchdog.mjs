// 服务器端守护：检查本机服务与隧道，挂了就拉起；本地（PC）侧的 TTS/隧道掉了会发 QQ 提醒。
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFileSync } from 'node:child_process';

const ROOT = 'C:/qq-bridge';
const LOG = path.join(ROOT, 'state', 'watchdog.log');
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const OWNER = Number(CFG.ownerQQ);
const SNOW = String(CFG.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TOKEN = CFG.snowluma?.accessToken || '';
const ALERT_COOLDOWN_MS = 30 * 60 * 1000;
// 2026-10-31：主人明确要求「别再私信提醒语音掉线」。默认关闭；
// 想恢复就在 config.json 里加 "watchdog": { "alertVoiceOffline": true }。
const ALERT_VOICE_OFFLINE = CFG.watchdog?.alertVoiceOffline === true;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try {
    const prev = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n') : [];
    prev.push(line);
    const keep = prev.filter(Boolean).slice(-2000);
    fs.writeFileSync(LOG, keep.join('\n') + '\n', 'utf8');
  } catch {}
}

function tcp(port, host = '127.0.0.1', timeout = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (ok) => { try { s.destroy(); } catch {} resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function httpOk(url, timeout = 5000) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout);
    const r = await fetch(url, { signal: ac.signal });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

function runTask(name) {
  try {
    execFileSync('schtasks.exe', ['/run', '/tn', name], { timeout: 15000 });
    return true;
  } catch (e) {
    log(`拉起任务失败 ${name}: ${e.message}`);
    return false;
  }
}


// 2026-11-07：今天 SnowLuma 被 watchdog 每分钟拉一次，且任务卡在 Running 导致 runTask 被 IgnoreNew 忽略。
// 这里加三件事：冷却、僵尸检测（先 /end 再 /run）、成功即清零。
const RECOVER_COOLDOWN_MS = 90 * 1000;
const START_GRACE_MS = 120 * 1000;
const ZOMBIE_END_COOLDOWN_MS = 5 * 60 * 1000;
const recoverState = new Map();

function taskStateOf(name) {
  try {
    const out = execFileSync('schtasks.exe', ['/query', '/tn', name, '/fo', 'csv', '/nh'], { timeout: 10000, encoding: 'utf8' });
    const m = /"([^"]*)"\s*$/.exec(String(out).trim());
    return m ? m[1].trim() : '';
  } catch { return ''; }
}

function recoverWithZombieGuard(name, port) {
  const now = Date.now();
  const st = recoverState.get(name) || { lastTryAt: 0, lastEndAt: 0, failCount: 0, firstDownAt: 0 };
  if (!st.firstDownAt) { st.firstDownAt = now; recoverState.set(name, st); log(port + ' ' + name + ' down, grace ' + Math.round(START_GRACE_MS / 1000) + 's'); return; }
  if (now - st.firstDownAt < START_GRACE_MS) { recoverState.set(name, st); return; }
  if (now - st.lastTryAt < RECOVER_COOLDOWN_MS) return;
  st.failCount += 1;
  const tState = taskStateOf(name);
  if (tState === 'Running' && st.failCount >= 2 && now - st.lastEndAt > ZOMBIE_END_COOLDOWN_MS) {
    try { execFileSync('schtasks.exe', ['/end', '/tn', name], { timeout: 15000 }); log(port + ' ' + name + ' 任务卡在 Running 但端口不通，已结束僵尸任务'); } catch (e) { log(port + ' ' + name + ' 结束僵尸任务失败：' + e.message); }
    st.lastEndAt = now;
    st.failCount = 0;
  }
  st.lastTryAt = now;
  recoverState.set(name, st);
  log(port + ' ' + name + ' 无响应，尝试拉起（第 ' + st.failCount + ' 次，任务状态 ' + (tState || '?') + '）');
  runTask(name);
}

function markHealthy(name) {
  const st = recoverState.get(name);
  if (st) st.firstDownAt = 0;
  if (st && st.failCount) { st.failCount = 0; st.lastTryAt = 0; log(name + ' 已恢复，失败计数归零'); }
}

const BRIDGE = 'C:/qq-bridge/src/bridge.js';
const GOLDEN = 'C:/qq-bridge/src/bridge.golden.js';
const MARKS = ['fastReplyV2', '[[AGENT]]', '切回快速通道待命', 'disciplineLine', 'AFFECTION_STAGES', 'startContextSlimV2', '你们最近聊到'];
let lastBridgeCheck = 0;

function checkBridgePatches() {
  const now = Date.now();
  if (now - lastBridgeCheck < 5 * 60 * 1000) return;
  lastBridgeCheck = now;
  try {
    const src = fs.readFileSync(BRIDGE, 'utf8');
    const missing = MARKS.filter((m) => !src.includes(m));
    if (!missing.length) return;
    log('bridge.js 缺少补丁：' + missing.join(',') + '，从 golden 恢复');
    fs.copyFileSync(GOLDEN, BRIDGE);
    try { execFileSync('schtasks.exe', ['/end', '/tn', 'QQ-Bridge'], { timeout: 15000 }); } catch {}
    setTimeout(() => {
      try { execFileSync('schtasks.exe', ['/run', '/tn', 'QQ-Bridge'], { timeout: 15000 }); log('bridge 已按 golden 重启'); } catch (e) { log('重启 bridge 失败：' + e.message); }
    }, 4000);
  } catch (e) {
    log('bridge 补丁检查失败：' + e.message);
  }
}

const state = { lastAlertAt: 0, voiceDown: false };

async function alertOwner(text) {
  if (!OWNER) return;
  const now = Date.now();
  if (now - state.lastAlertAt < ALERT_COOLDOWN_MS) return;
  state.lastAlertAt = now;
  try {
    const res = await fetch(`${SNOW}/send_private_msg`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
      body: JSON.stringify({ user_id: OWNER, message: [{ type: 'text', data: { text } }] }),
      signal: AbortSignal.timeout(10000)
    });
    log(`已发送告警：${text}（HTTP ${res.status}）`);
  } catch (e) {
    log(`告警发送失败：${e.message}`);
  }
}

async function tick() {
  checkBridgePatches();
  // 1) 生图服务（服务器本机）
  if (!(await httpOk('http://127.0.0.1:8899/health'))) {
    log('8899 生图服务无响应，尝试拉起 QQ-ImgService');
    runTask('QQ-ImgService');
  }
  // 2) DSH web
  if (!(await tcp(6792))) {
    log('6792 DSH web 无响应，尝试拉起 DSH-Web');
    runTask('DSH-Web');
  }
  // 3) bridge 控制台
  if (!(await tcp(3100))) {
    recoverWithZombieGuard('QQ-Bridge', 3100);
  } else {
    markHealthy('QQ-Bridge');
  }
  // 4) SnowLuma
  if (!(await tcp(3000))) {
    recoverWithZombieGuard('SnowLuma', 3000);
  } else {
    markHealthy('SnowLuma');
  }
  // 5) 本地 PC 的 TTS（经反向隧道）
  //    掉线只记一行日志（原来每分钟一行，一晚上 800+ 行），告警默认关闭。
  if (!(await httpOk('http://127.0.0.1:19880/health', 6000))) {
    if (!state.voiceDown) {
      state.voiceDown = true;
      log('19880 本地 TTS/隧道无响应（这一项服务器无法自行恢复；已按主人要求不再私信提醒）');
    }
    if (ALERT_VOICE_OFFLINE) {
      await alertOwner('【守护】本机语音/隧道掉线了（19880 无响应），需要在那台电脑上重启 TTS 和隧道。画图不受影响。');
    }
  } else if (state.voiceDown) {
    state.voiceDown = false;
    log('19880 本地 TTS/隧道已恢复');
  }
}

log('watchdog started');
tick().catch((e) => log('tick 异常：' + e.message));
setInterval(() => tick().catch((e) => log('tick 异常：' + e.message)), 60 * 1000);
