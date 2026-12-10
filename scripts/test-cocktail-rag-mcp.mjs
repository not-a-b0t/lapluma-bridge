#!/usr/bin/env node
// 冒烟测试：用 stdio 真起一遍 mcp-cocktail-rag.js，跑 initialize / tools/list / 若干 tools/call。
// 用途：改完 RAG（检索逻辑、KB、工具 schema）后确认 MCP 协议层没坏 —— 单测 KB 不覆盖这段。
//
//   node scripts/test-cocktail-rag-mcp.mjs
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(__dirname, '..', 'src', 'mcp-cocktail-rag.js');

const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'] });

let buf = '';
const waiters = new Map();
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const w = waiters.get(msg.id);
    if (w) { waiters.delete(msg.id); w(msg); }
  }
});

let stderr = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', (c) => { stderr += c; });

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
  child.stdin.write(payload + '\n');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 15000);
    waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

const failures = [];
const check = (cond, label) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { console.log(`  ✗ ${label}`); failures.push(label); }
};

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke-test', version: '1.0.0' },
  });
  console.log('initialize:', init.result?.serverInfo?.name);
  check(init.result?.serverInfo?.name === 'cocktail-rag', 'server 启动并握手');
  notify('notifications/initialized');

  const tools = await request('tools/list', {});
  const names = (tools.result?.tools ?? []).map((t) => t.name).sort();
  console.log('tools:', names.join(', '));
  check(names.length === 3, '注册 3 个工具');
  check(names.includes('cocktail_search'), '有 cocktail_search');
  check(names.includes('cocktail_by_ingredient'), '有 cocktail_by_ingredient');

  const text = (r) => r.result?.content?.[0]?.text ?? '';

  const r1 = await request('tools/call', { name: 'cocktail_search', arguments: { query: '内格罗尼' } });
  console.log('\n[内格罗尼]\n' + text(r1));
  check(/Negroni/.test(text(r1)) && !/French Negroni\s*·/.test(text(r1).split('\n')[1] ?? ''), '查内格罗尼命中正主');

  const r2 = await request('tools/call', { name: 'cocktail_search', arguments: { query: '血腥玛丽' } });
  console.log('\n[血腥玛丽]\n' + text(r2));
  check(/Bloody Mary/.test(text(r2)), '血腥玛丽命中 Bloody Mary');

  const r3 = await request('tools/call', { name: 'cocktail_search', arguments: { query: '适合夏天的清爽鸡尾酒', limit: 3 } });
  console.log('\n[清爽]\n' + text(r3));
  check(/Mojito|Fizz|Collins|Spritz|Cooler/i.test(text(r3)), '清爽类推荐给出气泡/薄荷类');

  const r4 = await request('tools/call', { name: 'cocktail_by_ingredient', arguments: { ingredients: ['金酒', '青柠'], limit: 3 } });
  console.log('\n[金酒+青柠]\n' + text(r4));
  check(text(r4).length > 20, '按配料检索有结果');

  const r5 = await request('tools/call', { name: 'cocktail_search', arguments: { query: '   ' } });
  check(r5.result?.isError === true, '空查询被拒绝');

  const r6 = await request('tools/call', { name: 'cocktail_search', arguments: { query: '[CQ:at,qq=123] 伏特加能调什么' } });
  console.log('\n[CQ 清洗]\n' + text(r6));
  check(!/CQ:at/.test(text(r6)) && text(r6).length > 20, 'CQ 码被清洗且仍有结果');

  const r7 = await request('tools/call', { name: 'cocktail_stats', arguments: {} });
  console.log('\n[stats] ' + text(r7));
  check(/杯/.test(text(r7)), 'stats 返回规模');
} catch (error) {
  console.error('测试异常：', error?.message ?? error);
  failures.push('异常中断');
} finally {
  child.stdin.end();
  child.kill();
  if (stderr.trim()) console.error('\n--- server stderr ---\n' + stderr.trim());
  console.log(`\n${failures.length === 0 ? '全部通过' : `失败 ${failures.length} 项：${failures.join(' / ')}`}`);
  process.exit(failures.length === 0 ? 0 : 1);
}
