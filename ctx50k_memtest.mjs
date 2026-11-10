// 1) contextSlim 80k -> 50k；记忆摘要 3 -> 5（只改明确注入点）
// 2) 用真实 agentToken 测 memory-append / memory-remove
import fs from 'node:fs';

const cfgPath = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
cfg.socialV2.contextSlim.maxHistoryTokens = 50000;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
console.log('contextSlim.maxHistoryTokens =', cfg.socialV2.contextSlim.maxHistoryTokens);

const bp = 'C:/qq-bridge/src/bridge.js';
let b = fs.readFileSync(bp, 'utf8');
const before = b;
const oldLine = "const topics = (st.activeTopics || []).filter((x) => x && x.text).slice(-3).map((x) => String(x.text).slice(0, 40));";
const newLine = "const topics = (st.activeTopics || []).filter((x) => x && x.text).slice(-5).map((x) => String(x.text).slice(0, 40));";
if (b.includes(oldLine)) { b = b.replace(oldLine, newLine); console.log('fast topics -> 5'); }
const occ = [...b.matchAll(/activeTopics[^\n]{0,80}slice\(-3\)/g)].map((m) => m[0]);
console.log('other slice(-3) sites:', occ.length);
if (b !== before) {
  fs.writeFileSync(bp + '.bak_ctx50k', before, 'utf8');
  fs.writeFileSync(bp, b, 'utf8');
}

// 记忆接口测试
const stPath = 'C:/qq-bridge/state/social-v2.json';
const key = 'private:2372525666';
const st0 = JSON.parse(fs.readFileSync(stPath, 'utf8'));
const token = st0.conversations[key]?.agentToken || '';
console.log('token len', token.length);
const headers = { 'content-type': 'application/json', 'x-agent-token': token };
async function call(path, body) {
  const r = await fetch('http://127.0.0.1:3100' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return [r.status, (await r.text()).slice(0, 200)];
}
console.log('append:', ...(await call('/api/socialV2/memory-append', { key, category: 'activeTopic', content: 'TEST-记忆工具验证', extra: { participants: ['博士'] } })));
const after = JSON.parse(fs.readFileSync(stPath, 'utf8')).conversations[key];
console.log('activeTopics now:', JSON.stringify((after.activeTopics || []).slice(-2)));
console.log('remove:', ...(await call('/api/socialV2/memory-remove', { key, category: 'activeTopic', content: 'TEST-记忆工具验证' })));
const final = JSON.parse(fs.readFileSync(stPath, 'utf8')).conversations[key];
console.log('after remove:', JSON.stringify((final.activeTopics || []).slice(-2)));
