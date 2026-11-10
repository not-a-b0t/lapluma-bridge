import { bridgeHarness } from './audit-bridge-harness.mjs';

const h = await bridgeHarness();
const server = h.startConsoleServer();
if (!server.listening) await new Promise((r) => server.once('listening', r));
const port = server.address().port;
const T = 'fixture-console-token';
const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}?token=${T}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

const a = await post('/api/socialV2/memory-append', { key: 'group:456', category: 'memberImpression', content: '程序员', extra: { target: '小明' } });
console.log('APPEND1', a.status, JSON.stringify(a.json).slice(0, 200));
const b = await post('/api/socialV2/memory-append', { key: 'group:456', category: 'memberImpression', content: '爱开玩笑', extra: { target: '小明', userId: '10001', preferredName: '老王' } });
console.log('APPEND2', b.status, JSON.stringify(b.json).slice(0, 240));
const st = h.getSocialV2State('group:456');
console.log('IMPRESSION', JSON.stringify(st.memberImpressions));
const g = await fetch(`http://127.0.0.1:${port}/api/socialV2/memory?key=group:456&token=${T}`).then((r) => r.json());
console.log('FORMATTED', JSON.stringify(g.formatted));

await new Promise((res) => server.close(res));
await h.close();
process.exit(0);
