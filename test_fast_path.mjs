import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const yml = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
const key = (/YMB_API_KEY:\s*(\S+)/.exec(yml) || [])[1] || '';
const persona = fs.readFileSync('C:/qq-bridge/fast-persona.md', 'utf8');
const t0 = Date.now();
const r = await fetch('https://88api.ai/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
  body: JSON.stringify({
    model: 'deepseek-v4.1-flash',
    messages: [
      { role: 'system', content: persona },
      { role: 'user', content: '最近的聊天记录：\n群友：今天好累啊\n群友：有人在吗\n\n现在有人 @你，你要回一条。当前好感度阶段：依赖。\n只输出要发的话本身，最多两条，每条一行。' }
    ],
    max_tokens: 90,
    temperature: 0.85
  }),
  signal: AbortSignal.timeout(30000)
});
const j = await r.json();
console.log('status', r.status, 'elapsed', Date.now() - t0, 'ms');
console.log('reply:', JSON.stringify(j?.choices?.[0]?.message?.content || '').slice(0, 300));
