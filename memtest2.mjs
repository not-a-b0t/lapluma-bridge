import fs from 'node:fs';

const key = 'private:2372525666';
const st = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json', 'utf8'));
const agentToken = st.conversations[key]?.agentToken || '';
const consoleToken = fs.readFileSync('C:/qq-bridge/state/console-token', 'utf8').trim();
const headers = {
  'content-type': 'application/json',
  'x-console-token': consoleToken,
  'x-agent-call': '1',
  'x-agent-token': agentToken
};
console.log('consoleToken len', consoleToken.length, 'agentToken len', agentToken.length);

async function call(path, body) {
  const r = await fetch('http://127.0.0.1:3100' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return [r.status, (await r.text()).slice(0, 220)];
}

console.log('append:', ...(await call('/api/socialV2/memory-append', { key, category: 'activeTopic', content: 'TEST-记忆工具验证', extra: { participants: ['博士'] } })));
let cur = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json', 'utf8')).conversations[key];
console.log('activeTopics now:', JSON.stringify((cur.activeTopics || []).slice(-2)));
console.log('remove:', ...(await call('/api/socialV2/memory-remove', { key, category: 'activeTopic', content: 'TEST-记忆工具验证' })));
cur = JSON.parse(fs.readFileSync('C:/qq-bridge/state/social-v2.json', 'utf8')).conversations[key];
console.log('after remove:', JSON.stringify((cur.activeTopics || []).slice(-2)));
