import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('C:/qq-bridge/img/api.json', 'utf8'));
const key = String(cfg.apiKey || '');
const r = await fetch('https://88api.ai/v1/models', { headers: { authorization: 'Bearer ' + key } });
const j = await r.json();
const ids = (j.data || []).map((m) => m.id);
const img = ids.filter((x) => /image|imagine|flux|dall|gpt-image|gemini.*image|seedream|qwen-image|midjourney|mj|sd|stable/i.test(x));
console.log('status', r.status, 'total', ids.length);
console.log('image models:', img.join('\n'));
console.log('--- all ---');
console.log(ids.slice(0, 60).join(', '));
