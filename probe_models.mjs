import fs from 'node:fs';

const yaml = fs.readFileSync('C:/Users/Administrator/.dsh/.credentials.yaml', 'utf8');
const getKey = (name) => {
  const m = new RegExp(name + ':\\s*(\\S+)').exec(yaml);
  return m ? m[1].trim() : '';
};

const ymb = getKey('YMB_API_KEY');
const xiaomi = getKey('XIAOMI_API_KEY');

const bigSystem = '你是聊天助手。'.repeat(700); // ~7k chars，模拟唤醒提示体量

async function probe(name, baseUrl, key, model, system, maxTokens = 30) {
  const t0 = Date.now();
  try {
    const r = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, { role: 'user', content: '说一句“好”。' }],
        max_tokens: maxTokens,
        temperature: 0.7
      }),
      signal: AbortSignal.timeout(180000)
    });
    const txt = await r.text();
    const ms = Date.now() - t0;
    let usage = '';
    try { const j = JSON.parse(txt); usage = JSON.stringify(j.usage || {}); } catch {}
    console.log(`${name}: ${r.status} ${ms}ms usage=${usage} ${txt.slice(0, 120).replace(/\n/g, ' ')}`);
  } catch (e) {
    console.log(`${name}: ERR ${Date.now() - t0}ms ${e.message}`);
  }
}

console.log('key lengths', ymb.length, xiaomi.length);
await probe('ymb small', 'https://88api.ai/v1', ymb, 'deepseek-v4.1-flash', '你是聊天助手。');
await probe('ymb big(7k)', 'https://88api.ai/v1', ymb, 'deepseek-v4.1-flash', bigSystem);
await probe('xiaomi small', 'https://api.xiaomimimo.com/v1', xiaomi, 'mimo-v2.6-flash', '你是聊天助手。');
