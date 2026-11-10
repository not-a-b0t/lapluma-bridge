// 定时任务 + 记忆整理 的桥接集成自检。
//
// 跑法：node scripts/test-tasks-consolidation.mjs
// 用真桥接（VM 里跑源码）+ 假 DSH，不碰真实 QQ/DSH/state。
//
// 覆盖三件事：
//   1) 定时任务控制台接口（增删查改 + dryRun 校验 + 白名单守卫）
//   2) 记忆的第四类（fact 长期事实）与爱称/UserId
//   3) 这些数据能正确落盘（social-v2.json）并注入提示词
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { bridgeHarness } from './audit-bridge-harness.mjs';

let failures = 0;
async function test(name, run) {
  try { await run(); console.log('PASS', name); }
  catch (error) { failures += 1; console.error('FAIL', name, '—', error?.stack ?? error); }
}

const TOKEN = 'fixture-console-token';

function listen(server) {
  if (server.listening) return Promise.resolve();
  return new Promise((resolve) => server.once('listening', resolve));
}

function call(port, path, { method = 'GET', body = null, token = TOKEN } = {}) {
  // 用 URL 而不是字符串拼接：路径里可能已经带了 ?id=xxx，拼第二个 ? 会让 token 解析不到。
  const url = new URL(`http://127.0.0.1:${port}${path}`);
  if (token) url.searchParams.set('token', token);
  return fetch(url, {
    method,
    // 控制台服务端的 CSRF 防护要求**所有非 GET** 都带 application/json（与前端 api() 一致）。
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
}

// ── 定时任务接口 ──────────────────────────────────────────────────────────
await test('任务接口：空列表起步', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const r = await call(server.address().port, '/api/socialV2/tasks');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.tasks, [], '初始无任务');
    assert.ok(typeof r.json.hint === 'string' && r.json.hint.length, '带说明文案给控制台渲染');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('任务接口：非法 cron 被拒且不写入', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    const bad = await call(port, '/api/socialV2/tasks', { method: 'POST', body: { id: 't1', key: 'group:456', cron: '0 8', prompt: '早安' } });
    assert.equal(bad.status, 400, '非法 cron 必须 400');
    assert.match(bad.json.error, /5 段/, `错误要能看懂：${bad.json.error}`);
    const list = await call(port, '/api/socialV2/tasks');
    assert.equal(list.json.tasks.length, 0, '失败的创建不该留下残条');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('任务接口：白名单外的目标被拒', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    // harness 默认白名单：group:456 / private:123
    const r = await call(server.address().port, '/api/socialV2/tasks', {
      method: 'POST',
      body: { id: 't1', key: 'group:99999', cron: '0 8 * * *', prompt: '早安' }
    });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /白名单/);
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('任务接口：dryRun 校验但不落盘', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    const r = await call(port, '/api/socialV2/tasks', {
      method: 'POST',
      body: { id: 'preview', key: 'group:1', cron: '*/30 9-18 * * 1-5', prompt: 'x', dryRun: true }
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.dryRun, true);
    assert.match(r.json.cronText, /周一|周二|周三|周四|周五|工作日/, `中文时间说明应包含工作日语义：${r.json.cronText}`);
    const list = await call(port, '/api/socialV2/tasks');
    assert.equal(list.json.tasks.length, 0, 'dryRun 不能写入');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('任务接口：创建 → 列表 → 删除', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    const created = await call(port, '/api/socialV2/tasks', {
      method: 'POST',
      body: { id: 'morning', key: 'group:456', cron: '0 8 * * *', prompt: '早安，看看群里有没有能接的话题', catchUp: 'skip', jitterMs: 120000 }
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.task.id, 'morning');
    assert.equal(created.json.task.key, 'group:456');
    assert.equal(created.json.task.cron, '0 8 * * *');
    assert.ok(created.json.task.cronText, '返回中文时间说明');
    assert.equal(created.json.task.enabled, true, '默认启用');

    const list = await call(port, '/api/socialV2/tasks');
    assert.equal(list.json.tasks.length, 1);
    assert.equal(list.json.tasks[0].id, 'morning');
    assert.ok(list.json.scheduler, '返回调度器参数');

    // 覆盖保存（同 id）
    const updated = await call(port, '/api/socialV2/tasks', {
      method: 'POST',
      body: { id: 'morning', key: 'group:456', cron: '0 9 * * *', prompt: '改过的提示', enabled: false }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.task.cron, '0 9 * * *');
    assert.equal(updated.json.task.enabled, false);
    const list2 = await call(port, '/api/socialV2/tasks');
    assert.equal(list2.json.tasks.length, 1, '同 id 覆盖而不是新增');

    const del = await call(port, '/api/socialV2/tasks?id=morning', { method: 'DELETE' });
    assert.equal(del.status, 200);
    const list3 = await call(port, '/api/socialV2/tasks');
    assert.equal(list3.json.tasks.length, 0);
    const delAgain = await call(port, '/api/socialV2/tasks?id=morning', { method: 'DELETE' });
    assert.equal(delAgain.status, 404, '重复删除给 404');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('任务接口：非法 ID 与超长内容被拒', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    const badId = await call(port, '/api/socialV2/tasks', {
      method: 'POST', body: { id: '任务 id 带空格', key: 'group:456', cron: '0 8 * * *', prompt: 'x' }
    });
    assert.equal(badId.status, 400);
    const longPrompt = await call(port, '/api/socialV2/tasks', {
      method: 'POST', body: { id: 'ok', key: 'group:456', cron: '0 8 * * *', prompt: '啊'.repeat(600) }
    });
    assert.equal(longPrompt.status, 400);
    assert.match(longPrompt.json.error, /过长/);
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

// ── 记忆：第四类（fact）与爱称 ────────────────────────────────────────────
await test('记忆接口：fact 类别要 subject，写入后能查回来', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;

    // 缺 subject 必须被拒（否则事实没有归属，注入 prompt 时没有上下文）
    const noSubject = await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'fact', content: '周三夜班' }
    });
    assert.equal(noSubject.status, 400, 'fact 缺 subject 必须 400');
    assert.match(noSubject.json.error, /subject/);

    const ok = await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'fact', content: '每周三夜班到凌晨两点', extra: { subject: '小明' } }
    });
    assert.equal(ok.status, 200);
    assert.match(ok.json.memory, /长期事实/, 'formatMemoryV2 必须输出长期事实段');
    assert.match(ok.json.memory, /小明/);
    assert.match(ok.json.memory, /每周三夜班到凌晨两点/);

    // 同一条事实重复写入：只累加证据，不产生第二条
    await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'fact', content: '每周三夜班到凌晨两点', extra: { subject: '小明' } }
    });
    const state = JSON.parse(fs.readFileSync(`${h.temp}/state/social-v2.json`, 'utf8'));
    const facts = state.conversations['group:456'].facts;
    assert.equal(facts.length, 1, `同一事实不应重复（实际 ${facts.length}）`);
    assert.equal(facts[0].evidenceCount, 2, '重复写入累加证据计数');

    // 按 fact 原文删除
    const removed = await call(port, '/api/socialV2/memory-remove', {
      method: 'POST', body: { key: 'group:456', category: 'fact', content: '每周三夜班到凌晨两点' }
    });
    assert.equal(removed.status, 200);
    const state2 = JSON.parse(fs.readFileSync(`${h.temp}/state/social-v2.json`, 'utf8'));
    assert.equal((state2.conversations['group:456'].facts || []).length, 0, '删除后落盘为 0 条');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('记忆接口：爱称写入后注入提示词，且要带 userId 才生效', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'memberImpression', content: '程序员', extra: { target: '小明' } }
    });
    // 本人说的：带 userId 且与已有 userId 一致 → 生效
    await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'memberImpression', content: '爱开玩笑', extra: { target: '小明', userId: '10001', preferredName: '老王' } }
    });
    const r = await call(port, '/api/socialV2/memory?key=group:456');
    assert.match(r.json.formatted, /他想被叫「老王」/, '爱称要出现在注入文本里');
    const st = h.getSocialV2State('group:456');
    assert.equal(st.memberImpressions['小明'].preferredName, '老王');
    assert.equal(st.memberImpressions['小明'].userId, '10001', 'userId 落到印象上');

    // 别人代设：userId 对不上 → 不生效
    await call(port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'memberImpression', content: '想改名', extra: { target: '小明', userId: '99999', preferredName: '老婆' } }
    });
    const st2 = h.getSocialV2State('group:456');
    assert.equal(st2.memberImpressions['小明'].preferredName, '老王', 'userId 不一致时不允许改别人爱称');
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

await test('记忆整理接口：状态可读，未启用时不误报', async () => {
  const h = await bridgeHarness();
  const server = h.startConsoleServer();
  try {
    await listen(server);
    const port = server.address().port;
    const r = await call(port, '/api/socialV2/memory/consolidation');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(typeof r.json.enabled, 'boolean');
    assert.ok(Array.isArray(r.json.conversations));
    assert.match(r.json.hint, /合并/, '说明里写明整理边界');
    const manual = await call(port, '/api/socialV2/memory/consolidate', { method: 'POST', body: { key: 'group:456' } });
    assert.ok([200, 404].includes(manual.status), `手动触发不该崩（实际 ${manual.status}）`);
  } finally { await new Promise((res) => server.close(res)); await h.close(); }
});

// ── 状态序列化：facts 字段必须能往返 ──────────────────────────────────────
await test('social-v2.json：facts 字段落盘并能读回', async () => {
  const h = await bridgeHarness();
  try {
    const st = h.getSocialV2State('group:456');
    st.facts = [{ subject: '小明', fact: '周三夜班', evidenceCount: 3, source: 'live', createdAt: 1, updatedAt: 2 }];
    // 通过记忆接口触发一次落盘
    const server = h.startConsoleServer();
    await listen(server);
    await call(server.address().port, '/api/socialV2/memory-append', {
      method: 'POST', body: { key: 'group:456', category: 'activeTopic', content: '随便一个话题' }
    });
    await new Promise((res) => server.close(res));

    const file = JSON.parse(fs.readFileSync(`${h.temp}/state/social-v2.json`, 'utf8'));
    assert.ok(Array.isArray(file.conversations['group:456'].facts), 'facts 字段被序列化');
    assert.equal(file.conversations['group:456'].facts[0].fact, '周三夜班');
    assert.equal(file.conversations['group:456'].facts[0].evidenceCount, 3);
  } finally { await h.close(); }
});

await test('social-v2.json：脏的 facts 数据在加载时被丢弃', async () => {
  // 用 harness 的 files 参数预置一份带脏 facts 的状态文件，让 main() 启动时走真实的加载路径。
  const dirty = {
    paused: false,
    conversations: {
      'group:456': {
        wakeConfig: {},
        recentMessages: [],
        unread: [],
        facts: [
          { subject: '小明', fact: '合法事实', evidenceCount: 2 },
          { subject: '', fact: '没有 subject 的要丢' },
          { fact: '没有 subject 的要丢' },
          '不是对象',
          { subject: '超长'.repeat(60), fact: 'x'.repeat(400), evidenceCount: 999 }
        ]
      }
    }
  };
  const h = await bridgeHarness({ files: { 'state/social-v2.json': dirty } });
  try {
    const st = h.getSocialV2State('group:456');
    assert.ok(Array.isArray(st.facts), 'facts 字段被初始化成数组');
    // 3 条脏数据里，「没有 subject」的两条被丢；「超长」那条只是被截断/夹值，仍然合法所以保留。
    assert.equal(st.facts.length, 2, `丢 2 条、留 2 条（实际 ${st.facts.length}）`);
    const kept = st.facts.find((f) => f.subject === '小明');
    assert.ok(kept, '合法那条原样保留');
    assert.equal(kept.evidenceCount, 2);
    const long = st.facts.find((f) => f.subject !== '小明');
    assert.ok(long, '超长那条被截断后保留');
    assert.ok(long.subject.length <= 60, `subject 被截断到 60（实际 ${long.subject.length}）`);
    assert.ok(long.fact.length <= 200, `fact 被截断到 200（实际 ${long.fact.length}）`);
    assert.equal(long.evidenceCount, 99, 'evidenceCount 被夹到上限 99');
  } finally { await h.close(); }
});

console.log(`\n${failures === 0 ? '✅ 全部通过' : `❌ ${failures} 项失败`}`);
process.exit(failures === 0 ? 0 : 1);
