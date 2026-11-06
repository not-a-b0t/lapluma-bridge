#!/usr/bin/env node
// 按分类重排 QQ 收藏表情的显示顺序（只移动，不删除、不改备注、不重新收藏）。
//
// 背景：QQ 收藏表情面板的顺序 = 收藏时间顺序，表情一多就变成一堆不相关的图混排，
// 找一张要翻半天。这个脚本按「分类 → 组内常用度」重排，让同类表情挨在一起。
//
// 为什么不用「全部删除再按顺序重新收藏」：那会丢掉收藏时间、动画表情的原始字节要重新
// 从聊天记录里找，而且中途任何一次失败都会留下半套收藏。SnowLuma 提供
// `move_custom_face_to_front`，纯移动即可得到任意排列，且随时可以按备份顺序移回去。
//
// 顺序语义（实测，v1.14.x）：
//   - `fetch_custom_face_detail` 返回的数组是 **旧 → 新**（最早收藏在前）。
//   - `move_custom_face_to_front` 把目标移到面板最前，在数组里表现为 **移动到末尾**。
//   - 所以：**面板顺序 = 数组逆序**；连续 move 的顺序 = 期望的数组顺序。
//   本脚本对外（计划文件、日志、`--verify` 输出）一律用「面板顺序」，内部自行取反。
//
// 用法（在桥接目录执行，读同一个 config.json）：
//   node scripts/reorder-stickers.mjs --backup                 # 备份当前顺序
//   node scripts/reorder-stickers.mjs --plan                   # 打印当前 vs 目标
//   node scripts/reorder-stickers.mjs --apply                  # 执行重排
//   node scripts/reorder-stickers.mjs --verify                 # 只校验
//   node scripts/reorder-stickers.mjs --restore state/sticker-order-backup-<ts>.json
//
// 计划文件（默认 <state>/sticker-order.json）：
//   { "groups": [ { "name": "开心·夸夸", "ids": ["<emoji_id>", ...] }, ... ] }
//   组顺序 = 面板从左到右；组内顺序 = 文件里的顺序。计划里的 id 必须与线上收藏集合一致，
//   缺一个或多一个都会拒绝执行（避免 QQ 侧新增/删除表情后按旧计划乱排）。

import fs from 'node:fs';
import path from 'node:path';

const TIMEOUT_MS = 20000;

function parseArgs(argv) {
  const opts = {
    mode: 'plan',
    planFile: '',
    configFile: process.env.QQ_BRIDGE_CONFIG || path.resolve('config.json'),
    stateDir: process.env.QQ_BRIDGE_STATE_DIR || path.resolve('state'),
    restoreFile: ''
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--plan') opts.mode = 'plan';
    else if (arg === '--apply') opts.mode = 'apply';
    else if (arg === '--verify') opts.mode = 'verify';
    else if (arg === '--backup') opts.mode = 'backup';
    else if (arg === '--restore') { opts.mode = 'restore'; opts.restoreFile = String(argv[++i] || '').trim(); }
    else if (arg === '--plan-file') opts.planFile = String(argv[++i] || '').trim();
    else if (arg === '--config') opts.configFile = String(argv[++i] || '').trim();
    else if (arg === '--state-dir') opts.stateDir = String(argv[++i] || '').trim();
    else if (arg === '--help' || arg === '-h') { opts.mode = 'help'; }
    else throw new Error(`未知参数：${arg}`);
  }
  if (!opts.planFile) opts.planFile = path.join(opts.stateDir, 'sticker-order.json');
  return opts;
}

function loadEndpoint(configFile) {
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const httpUrl = String(raw?.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = String(raw?.snowluma?.accessToken || '');
  return { httpUrl, token };
}

function makeClient({ httpUrl, token }) {
  async function call(action, params = {}) {
    const res = await fetch(`${httpUrl}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(params ?? {}),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.status !== 'ok' || body?.retcode !== 0) {
      throw new Error(`OneBot HTTP ${action} 失败：${body?.wording || body?.retcode || res.status}`);
    }
    return body;
  }

  // 返回 QQ 侧当前的收藏表情（数组顺序：旧 → 新）。
  async function listFaces() {
    const body = await call('fetch_custom_face_detail', { count: 500 });
    if (!Array.isArray(body?.data)) throw new Error('fetch_custom_face_detail 返回的 data 不是数组');
    return body.data.map((item) => ({
      id: String(item?.emoji_id || item?.resId || '').trim(),
      desc: String(item?.desc || '').trim()
    })).filter((item) => item.id);
  }

  // move 到面板最前（= 数组末尾）。
  async function moveToFront(id) {
    await call('move_custom_face_to_front', { emoji_id: id });
  }

  return { listFaces, moveToFront };
}

// 期望的面板顺序（左 → 右）转成 QQ 数组顺序（旧 → 新）。
function panelToArrayOrder(panelOrder) {
  return [...panelOrder].reverse();
}

// 把数组顺序变成面板顺序（日志与计划文件都用这个方向）。
function arrayToPanelOrder(arrayOrder) {
  return [...arrayOrder].reverse();
}

function loadPlan(planFile) {
  const raw = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const groups = Array.isArray(raw?.groups) ? raw.groups : [];
  if (!groups.length) throw new Error(`计划文件没有 groups：${planFile}`);
  const seen = new Set();
  const panel = [];
  const labels = new Map();
  for (const group of groups) {
    const name = String(group?.name || '').trim() || '未命名分组';
    const ids = Array.isArray(group?.ids) ? group.ids.map((id) => String(id).trim()).filter(Boolean) : [];
    if (!ids.length) throw new Error(`分组「${name}」没有任何表情`);
    for (const id of ids) {
      if (seen.has(id)) throw new Error(`计划里重复出现同一个表情：${id}（分组「${name}」）`);
      seen.add(id);
      panel.push(id);
      labels.set(id, name);
    }
  }
  return { groups: groups.map((g) => String(g?.name || '').trim()), panel, labels, size: panel.length };
}

// 计划里的 id 集合必须与线上完全一致：QQ 侧多一个/少一个都说明计划过期了。
function assertSameSet(plan, faces) {
  const live = new Set(faces.map((f) => f.id));
  const missing = [...plan.panel].filter((id) => !live.has(id));
  const extra = [...live].filter((id) => !plan.labels.has(id));
  if (missing.length || extra.length) {
    const byId = new Map(faces.map((f) => [f.id, f.desc]));
    const lines = [];
    if (missing.length) lines.push(`计划里有、QQ 侧没有（${missing.length}）：${missing.map((id) => `${id}${byId.get(id) ? `（${byId.get(id)}）` : ''}`).join('、')}`);
    if (extra.length) lines.push(`QQ 侧有、计划里没有（${extra.length}）：${extra.map((id) => `${id}${byId.get(id) ? `（${byId.get(id)}）` : ''}`).join('、')}`);
    throw new Error(`计划与线上收藏不一致，已拒绝执行（先更新计划文件）：\n${lines.join('\n')}`);
  }
}

function describe(faces) {
  const byId = new Map(faces.map((f) => [f.id, f.desc]));
  return (id) => byId.get(id) || '（无备注）';
}

function printPanelPanel(label, panel, labelOf) {
  console.log(`${label}（面板左 → 右，共 ${panel.length} 张）：`);
  panel.forEach((id, index) => {
    console.log(`  ${String(index + 1).padStart(2, '0')}. ${labelOf(id)}`);
  });
}

function diffPanel(plan, currentPanel) {
  const moves = [];
  for (let i = 0; i < plan.panel.length; i += 1) {
    if (currentPanel[i] !== plan.panel[i]) moves.push(i);
  }
  return moves;
}

function backupPath(stateDir) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return path.join(stateDir, `sticker-order-backup-${stamp}.json`);
}

function writeBackup(stateDir, faces) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = backupPath(stateDir);
  const payload = {
    savedAt: new Date().toISOString(),
    note: 'QQ 收藏表情顺序快照（数组顺序：旧 → 新）。用 --restore 还原。',
    order: faces.map((f) => f.id),
    items: faces
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  return file;
}

// 连续 move 的调用顺序 = 期望的数组顺序；每个 move 都是「插到最前，落在数组末尾」。
async function applyArrayOrder(client, targetArrayOrder, total) {
  for (let i = 0; i < targetArrayOrder.length; i += 1) {
    await client.moveToFront(targetArrayOrder[i]);
    if (total && (i + 1) % 10 === 0) console.log(`  … 已移动 ${i + 1}/${total}`);
  }
}

function printHelp() {
  console.log(`用法：node scripts/reorder-stickers.mjs <mode> [options]

  --plan             打印当前面板顺序与计划顺序的差异（默认）
  --apply            按计划重排（失败即停，可用 --restore 回滚）
  --verify           只校验线上顺序是否等于计划
  --backup           把当前顺序快照到 <state>/sticker-order-backup-<ts>.json
  --restore <file>   按快照文件还原顺序

  --plan-file <f>    计划文件，默认 <state>/sticker-order.json
  --config <f>       config.json，默认 $QQ_BRIDGE_CONFIG 或 ./config.json
  --state-dir <d>    state 目录，默认 $QQ_BRIDGE_STATE_DIR 或 ./state
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'help') { printHelp(); return 0; }

  const client = makeClient(loadEndpoint(opts.configFile));

  if (opts.mode === 'backup') {
    const faces = await client.listFaces();
    const file = writeBackup(opts.stateDir, faces);
    console.log(`已备份 ${faces.length} 张表情的顺序：${file}`);
    return 0;
  }

  if (opts.mode === 'restore') {
    if (!opts.restoreFile) throw new Error('--restore 需要快照文件路径');
    const snap = JSON.parse(fs.readFileSync(opts.restoreFile, 'utf8'));
    const order = Array.isArray(snap?.order) ? snap.order.map((id) => String(id).trim()).filter(Boolean) : [];
    if (!order.length) throw new Error(`快照里没有 order：${opts.restoreFile}`);
    const faces = await client.listFaces();
    if (faces.length !== order.length) {
      throw new Error(`快照有 ${order.length} 张，线上有 ${faces.length} 张，数量不一致，已拒绝还原`);
    }
    // 数量相同但集合不同（期间删了 A 又收了 B）同样拒绝：move 一个不存在的 id 会半途失败。
    const live = new Set(faces.map((f) => f.id));
    const stale = order.filter((id) => !live.has(id));
    if (stale.length) {
      throw new Error(`快照里有 ${stale.length} 个表情已不在收藏中（例如 ${stale[0]}），需人工重排`);
    }
    console.log(`还原到快照 ${path.basename(opts.restoreFile)}（${order.length} 张）…`);
    await applyArrayOrder(client, order, order.length);
    const after = (await client.listFaces()).map((f) => f.id);
    if (JSON.stringify(after) !== JSON.stringify(order)) throw new Error('还原后顺序与快照不一致');
    console.log('还原完成，顺序与快照一致。');
    return 0;
  }

  const plan = loadPlan(opts.planFile);
  const faces = await client.listFaces();
  assertSameSet(plan, faces);
  const labelOf = describe(faces);
  const currentPanel = arrayToPanelOrder(faces.map((f) => f.id));

  if (opts.mode === 'verify') {
    const diff = diffPanel(plan, currentPanel);
    if (diff.length) {
      console.log(`✗ 顺序与计划不一致：有 ${diff.length} 个位置不同`);
      diff.slice(0, 10).forEach((i) => console.log(`  面板第 ${i + 1} 位：现「${labelOf(currentPanel[i])}」→ 计划「${labelOf(plan.panel[i])}」`));
      return 1;
    }
    console.log(`✓ 顺序与计划一致（${plan.panel.length} 张，${plan.groups.length} 个分组）`);
    return 0;
  }

  if (opts.mode === 'plan') {
    printPanelPanel('当前顺序', currentPanel, labelOf);
    printPanelPanel('计划顺序', plan.panel, labelOf);
    const diff = diffPanel(plan, currentPanel);
    console.log(diff.length ? `\n需要移动 ${diff.length} 个位置。` : '\n当前顺序已经是计划顺序，无需移动。');
    return 0;
  }

  // apply：顺序已经一致就直接收工（不写多余快照），否则先备份 → 逐张 move → 校验。
  if (diffPanel(plan, currentPanel).length === 0) {
    console.log('当前顺序已经是计划顺序，未做任何移动。');
    return 0;
  }
  const backup = writeBackup(opts.stateDir, faces);
  console.log(`已备份当前顺序：${backup}`);
  const target = panelToArrayOrder(plan.panel);
  console.log(`开始重排 ${plan.panel.length} 张表情（${plan.groups.join(' → ')}）…`);
  await applyArrayOrder(client, target, target.length);
  const afterPanel = arrayToPanelOrder((await client.listFaces()).map((f) => f.id));
  if (JSON.stringify(afterPanel) !== JSON.stringify(plan.panel)) {
    throw new Error(`重排后顺序与计划不一致，可用 --restore ${backup} 回滚`);
  }
  console.log(`重排完成，${plan.panel.length} 张表情已按 ${plan.groups.length} 个分组排好。`);
  console.log(`回滚命令：node scripts/reorder-stickers.mjs --restore ${path.relative(process.cwd(), backup)}`);
  return 0;
}

main().then((code) => {
  process.exitCode = code ?? 0;
}).catch((error) => {
  console.error(`✗ ${error?.message ?? error}`);
  process.exitCode = 1;
});
