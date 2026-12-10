// La Pluma 桥接面板 —— AgentSoul v4 用户插件
// ============================================================================
// 这个插件**不实现任何业务**，只做代理：把 AgentSoul 的 /api/p/lapluma-bridge/*
// 转发到羽毛笔 qq-bridge 的 /api/lapluma/*，两边共用同一套契约（lapluma-api-v1）。
//
// 为什么这样设计：
//   · 契约在 qq-bridge 侧（7 个接口），面板侧只换壳；
//   · DSH 插件（lapluma）已经在跑同一套契约，这个插件是第二个壳；
//   · 所以这里**一个字都不做字段白名单**——白名单在桥接侧（pickTools/pickWhitelist/pickRoute），
//     重复实现只会产生第二份会漂移的真相。
//
// 依赖：agent-soul 本机运行 + qq-bridge :3100 可达 + config.json 有 consoleToken。
// 缺任何一项，这里会返回明确的 503/502，而不是静默失败。

import fs from 'node:fs';

const DEFAULTS = {
  bridgeUrl: 'http://127.0.0.1:3100',
  configPath: 'C:/qq-bridge/config.json',
  timeoutMs: 8000,
};

const ROUTES = [
  { local: '/api/p/lapluma-bridge/status',           down: '/api/status',                    readOnly: true },
  { local: '/api/p/lapluma-bridge/turns',            down: '/api/console/turn-diagnostics',  readOnly: true },
  { local: '/api/p/lapluma-bridge/media',            down: '/api/console/media',             readOnly: true },
  { local: '/api/p/lapluma-bridge/fast-text-order',  down: '/api/console/fast-text-order',   readOnly: false },
  { local: '/api/p/lapluma-bridge/whitelist',        down: '/api/whitelist',                 readOnly: false },
  { local: '/api/p/lapluma-bridge/tools',            down: '/api/socialV2/config',           readOnly: false },
  { local: '/api/p/lapluma-bridge/routes',           down: '/api/dsh/routes',                readOnly: false },
];

function readConsoleToken(cfg) {
  const injected = String(process.env.LAPLUMA_CONSOLE_TOKEN || '').trim();
  if (injected) return { token: injected, source: 'env' };
  try {
    const raw = fs.readFileSync(cfg.configPath, 'utf8').replace(/\uFEFF/g, '');
    const token = String(JSON.parse(raw).consoleToken || '').trim();
    if (token) return { token, source: 'config' };
    return { token: '', source: 'config-missing-field' };
  } catch (error) {
    return { token: '', source: 'config-unreadable', error: String(error?.message ?? error).slice(0, 120) };
  }
}

async function callBridge(cfg, pathname, init = {}) {
  const { token, source, error } = readConsoleToken(cfg);
  if (!token) {
    return {
      status: 503,
      body: { ok: false, error: '桥接控制台令牌不可读（' + source + '）', hint: '检查 config.json 的 consoleToken，或设置 LAPLUMA_CONSOLE_TOKEN', detail: error || null },
    };
  }
  try {
    const response = await fetch(cfg.bridgeUrl.replace(/\/$/, '') + pathname, {
      ...init,
      headers: { 'x-console-token': token, ...(init.headers || {}) },
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { ok: false, error: '桥接返回了非 JSON 内容', raw: text.slice(0, 300) }; }
    return { status: response.status, body };
  } catch (error) {
    const msg = String(error?.message ?? error).slice(0, 160);
    const isTimeout = /timeout|abort/i.test(msg);
    return { status: isTimeout ? 504 : 502, body: { ok: false, error: (isTimeout ? '桥接响应超时' : '桥接连不上') + '：' + msg, bridge: cfg.bridgeUrl } };
  }
}

function resolveCfg(api) {
  const saved = (() => { try { return api.settings ? api.settings() : {}; } catch { return {}; } })();
  return {
    bridgeUrl: String(saved.bridgeUrl || DEFAULTS.bridgeUrl).replace(/\/$/, ''),
    configPath: String(saved.configPath || DEFAULTS.configPath),
    timeoutMs: Number(saved.timeoutMs) > 0 ? Number(saved.timeoutMs) : DEFAULTS.timeoutMs,
  };
}

export async function activate(api) {
  // 每个路由只做三件事：取值、转发、把状态码原样带回。
  for (const route of ROUTES) {
    api.registerRoute('GET', route.local, async () => {
      const cfg = resolveCfg(api);
      const r = await callBridge(cfg, route.down);
      if (r.status >= 400 && !r.body.ok) r.body.contract = 'lapluma-api-v1';
      return r.body;
    });
    if (route.readOnly) {
      api.registerRoute('POST', route.local, async () => ({ ok: false, error: '该接口只读' }));
      continue;
    }
    api.registerRoute('POST', route.local, async (req) => {
      const cfg = resolveCfg(api);
      const body = req && req.body && typeof req.body === 'object' ? req.body : {};
      const r = await callBridge(cfg, route.down, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.status >= 400 && !r.body.ok) r.body.contract = 'lapluma-api-v1';
      return r.body;
    });
  }

  // 一个自检接口：面板首屏先打这个，一眼看出三件事都通不通。
  api.registerRoute('GET', '/api/p/lapluma-bridge/health', async () => {
    const cfg = resolveCfg(api);
    const { token, source } = readConsoleToken(cfg);
    const probe = token ? await callBridge(cfg, '/api/status') : { status: 503, body: { ok: false, error: '无令牌' } };
    return {
      ok: Boolean(token) && probe.status === 200,
      contract: 'lapluma-api-v1',
      bridge: cfg.bridgeUrl,
      reachable: probe.status === 200,
      bridgeStatus: probe.status,
      bridgeError: probe.status === 200 ? null : (probe.body?.error || null),
      tokenSource: source,
      hasToken: Boolean(token),
      plugin: 'lapluma-bridge',
      version: '1.0.0',
    };
  });

  api.log && api.log('lapluma-bridge 已挂载：7 个代理路由 + 1 个健康检查', 'info');
}

export function deactivate() {
  // 路由与 disposer 由 PluginHost 的 ctx 自动 LIFO 回收，这里不需要手动清。
}
