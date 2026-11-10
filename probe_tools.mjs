import fs from 'node:fs';

const yaml = fs.readFileSync('C:/Users/Administrator/.dsh/.credentials.yaml', 'utf8');
const getKey = (n) => ((new RegExp(n + ':\\s*(\\S+)')).exec(yaml) || [])[1];

const tools = [{
  type: 'function',
  function: {
    name: 'qq_send_message',
    description: 'send a QQ message',
    parameters: { type: 'object', properties: { messages: { type: 'string' } }, required: ['messages'] }
  }
}];

async function probe(name, base, key, model) {
  const t0 = Date.now();
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '用工具发一条消息：你好' }],
        tools,
        tool_choice: 'auto',
        max_tokens: 200
      }),
      signal: AbortSignal.timeout(60000)
    });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch {}
    const msg = j?.choices?.[0]?.message;
    const tc = msg?.tool_calls;
    const content = String(msg?.content || '');
    console.log(name, 'status', r.status, 'ms', Date.now() - t0,
      'tool_calls', tc ? tc.length : 0,
      'content', content.slice(0, 120).replace(/\n/g, ' '),
      r.status !== 200 ? txt.slice(0, 200) : '');
  } catch (e) {
    console.log(name, 'ERR', Date.now() - t0, e.name, e.message);
  }
}

await probe('ymb/v4.1', 'https://88api.ai/v1', getKey('YMB_API_KEY'), 'deepseek-v4.1-flash');
await probe('mrfz/v4.1', 'https://88api.ai/v1', getKey('MRFZ_API_KEY'), 'deepseek-v4.1-flash');
await probe('xiaomi/mimo', 'https://api.xiaomimimo.com/v1', getKey('XIAOMI_API_KEY'), 'mimo-v2.6-flash');
