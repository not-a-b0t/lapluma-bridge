// 给 qq_draw 加 mode 参数（default/self/text），并在描述里写清分工
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/mcp-snowluma-safe.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 描述
const oldDesc = "按提示词画一张图，直接发到当前会话。图用本机图片服务生成，通常 20~40 秒。prompt 用英文 danbooru 标签（如 \"1girl, silver hair, school uniform, upper body, best quality\"）；caption 是可选中中文说明（≤200 字）。调用后先发一句「在画了」安抚，不要重复调用。";
const newDesc = "按提示词画一张图，直接发到当前会话。选对模式：mode=default 日常生图（grok，20~40 秒）；mode=self 画你自己（gemini + 立绘参考图，更像你，慢一些）；mode=text 需要图里带文字/海报/排版（gpt-image-2）。prompt 用英文 danbooru 标签；caption 是可选中中文说明（≤200 字）。调用后先发一句「在画了」安抚，不要重复调用。";
if (t.includes(oldDesc)) { t = t.replace(oldDesc, newDesc); done.push('desc'); } else console.log('MISS desc');

// 2) schema 加 mode
const oldSchema = "      seed: z.number().optional().describe('可选，随机种子')\n    },";
const newSchema = "      seed: z.number().optional().describe('可选，随机种子'),\n      mode: z.enum(['default', 'self', 'text']).optional().describe('default 日常生图；self 画自己（用立绘参考）；text 需要文字/海报')\n    },";
if (t.includes(oldSchema)) { t = t.replace(oldSchema, newSchema); done.push('schema'); } else console.log('MISS schema');

// 3) 解构与请求体
const oldArgs = "async ({ key, token, prompt, caption, width, height, seed }) => {";
if (t.includes(oldArgs)) { t = t.replace(oldArgs, "async ({ key, token, prompt, caption, width, height, seed, mode }) => {"); done.push('args'); } else console.log('MISS args');
const oldBody = "body: JSON.stringify({ prompt, width, height, seed }),";
if (t.includes(oldBody)) { t = t.replace(oldBody, "body: JSON.stringify({ prompt, width, height, seed, mode: mode || 'default' }),"); done.push('body'); } else console.log('MISS body');

if (t !== before) {
  fs.writeFileSync(p + '.bak_imgmodes', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
