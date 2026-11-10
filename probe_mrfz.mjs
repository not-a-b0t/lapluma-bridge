import fs from 'node:fs';

const yaml = fs.readFileSync('C:/Users/Administrator/.dsh/.credentials.yaml', 'utf8');
const getKey = (name) => {
  const m = new RegExp(name + ':\\s*(\\S+)').exec(yaml);
  return m ? m[1].trim() : '';
};

async function probe(name, baseUrl, key, model) {
  const t0 = Date.now();
  try {
    const r = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '说一句“好”。' }], max_tokens: 20 }),
      signal: AbortSignal.timeout(60000)
    });
    await r.text();
    console.log(name, r.status, Date.now() - t0 + 'ms');
  } catch (e) {
    console.log(name, 'ERR', Date.now() - t0 + 'ms', e.message);
  }
}

const mrfz = getKey('MRFZ_API_KEY');
const ymb = getKey('YMB_API_KEY');
await probe('mrfz', 'https://88api.ai/v1', mrfz, 'deepseek-v4.1-flash');
await probe('ymb', 'https://88api.ai/v1', ymb, 'deepseek-v4.1-flash');
