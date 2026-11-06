// 收藏表情重排工具自检（不连真 QQ）：用本地假 OneBot 服务模拟
// `fetch_custom_face_detail` / `move_custom_face_to_front`，验证
//   1) 面板顺序 ↔ 数组顺序的取反语义（move 落到数组末尾）
//   2) --apply 之后可达计划顺序，--verify 返回 0
//   3) 计划与线上集合不一致时拒绝执行（一张都不动）
//   4) --backup / --restore 能还原
//
// 注意：子进程必须异步启动（spawn + await close）。用 spawnSync 会在子进程发请求期间
// 阻塞本进程的事件循环，假 OneBot 服务无法应答，测试会一直挂到超时。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'reorder-stickers.mjs');

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.error(`  ❌ ${name}`); }
}

// 假 OneBot：faces 数组是「旧 → 新」；move_custom_face_to_front 把目标挪到数组末尾。
function startFakeOneBot(initial) {
  const state = { faces: initial.map((id) => ({ emoji_id: id, desc: `desc-${id}` })), moves: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const action = String(req.url || '').replace(/^\//, '');
      const params = raw ? JSON.parse(raw) : {};
      const reply = (body) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (action === 'fetch_custom_face_detail') {
        reply({ status: 'ok', retcode: 0, data: state.faces });
        return;
      }
      if (action === 'move_custom_face_to_front') {
        const id = String(params.emoji_id || '');
        const idx = state.faces.findIndex((f) => f.emoji_id === id);
        if (idx < 0) { reply({ status: 'failed', retcode: 100, wording: 'not found' }); return; }
        const [item] = state.faces.splice(idx, 1);
        state.faces.push(item); // 面板最前 = 数组末尾
        state.moves.push(id);
        reply({ status: 'ok', retcode: 0, data: null });
        return;
      }
      reply({ status: 'failed', retcode: 1404, wording: 'unsupported action' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, state, base: `http://127.0.0.1:${port}` });
    });
  });
}

function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT, stdio: 'ignore' });
    child.on('close', (status) => resolve({ status }));
  });
}

const ids = (state) => state.faces.map((f) => f.emoji_id);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-order-'));
const initial = ['a', 'b', 'c', 'd', 'e'];
const { server, state, base } = await startFakeOneBot(initial);
const configFile = path.join(tmp, 'config.json');
fs.writeFileSync(configFile, JSON.stringify({ snowluma: { httpUrl: base, accessToken: 'test-token' } }), 'utf8');
const planFile = path.join(tmp, 'sticker-order.json');
// 面板顺序（左 → 右）= e d a b c；对应数组顺序 c b a d e
fs.writeFileSync(planFile, JSON.stringify({
  groups: [
    { name: 'G1', ids: ['e', 'd'] },
    { name: 'G2', ids: ['a', 'b', 'c'] }
  ]
}), 'utf8');
const common = ['--config', configFile, '--state-dir', tmp, '--plan-file', planFile];

console.log('## 初始状态');
ok(JSON.stringify(ids(state)) === JSON.stringify(initial), '数组顺序为 a b c d e');

console.log('## 计划过期时拒绝执行');
{
  const stalePlan = path.join(tmp, 'stale.json');
  fs.writeFileSync(stalePlan, JSON.stringify({ groups: [{ name: 'G', ids: ['a', 'b', 'c', 'd'] }] }), 'utf8');
  const res = await run(['--apply', '--config', configFile, '--state-dir', tmp, '--plan-file', stalePlan]);
  ok(res.status !== 0, '少一个表情时 --apply 退出码非 0');
  ok(JSON.stringify(ids(state)) === JSON.stringify(initial), '拒绝执行时一张都不移动');
}

let backupFile = '';
console.log('## 备份');
{
  const res = await run(['--backup', '--config', configFile, '--state-dir', tmp]);
  ok(res.status === 0, '--backup 退出码 0');
  const backups = fs.readdirSync(tmp).filter((f) => f.startsWith('sticker-order-backup-'));
  ok(backups.length === 1, '生成一个快照文件');
  if (backups.length === 1) {
    backupFile = path.join(tmp, backups[0]);
    const snap = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    ok(JSON.stringify(snap.order) === JSON.stringify(initial), '快照顺序等于当前数组顺序');
  }
}

console.log('## 重排 + 校验');
{
  const res = await run(['--apply', ...common]);
  ok(res.status === 0, '--apply 退出码 0');
  const expectedArray = ['c', 'b', 'a', 'd', 'e'];
  ok(JSON.stringify(ids(state)) === JSON.stringify(expectedArray), '数组顺序 = 计划面板顺序的逆序');
  ok(state.moves.length === initial.length, `共移动 ${state.moves.length} 次`);
  const verify = await run(['--verify', ...common]);
  ok(verify.status === 0, '--verify 通过');
}

console.log('## 幂等：顺序已一致时不再移动');
{
  const before = state.moves.length;
  const res = await run(['--apply', ...common]);
  ok(res.status === 0, '再次 --apply 退出码 0');
  ok(state.moves.length === before, '没有产生新的移动');
}

console.log('## 还原');
{
  ok(Boolean(backupFile), '拿到重排前的快照路径');
  if (backupFile) {
    const res = await run(['--restore', backupFile, '--config', configFile, '--state-dir', tmp]);
    ok(res.status === 0, '--restore 退出码 0');
    ok(JSON.stringify(ids(state)) === JSON.stringify(initial), '还原后数组顺序回到 a b c d e');
  }
}

server.close();
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
