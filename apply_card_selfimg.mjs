// 在服务器上执行：替换角色卡、把“自己的形象”换成立绘、改 qq_get_self_image 的文案
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = 'C:/qq-bridge';
const cardSrc = path.join(ROOT, 'tmp-card.md');
const cardDst = path.join(ROOT, 'roles', '羽毛笔.md');
const assets = path.join(ROOT, 'assets');
const selfPng = path.join(assets, 'deepseek娘.png');
const refJpg = path.join(ROOT, 'roles', 'refs', '羽毛笔', '01-全身立绘.jpg');
const FF = 'C:/tools/ffmpeg/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe';

// 1) 角色卡
if (fs.existsSync(cardDst)) fs.copyFileSync(cardDst, cardDst + '.bak_newcard');
fs.copyFileSync(cardSrc, cardDst);
console.log('card replaced, bytes', fs.statSync(cardDst).size);

// 2) 形象图 -> 立绘
fs.mkdirSync(assets, { recursive: true });
if (fs.existsSync(selfPng)) fs.copyFileSync(selfPng, selfPng + '.bak_fish');
try {
  execFileSync(FF, ['-y', '-loglevel', 'error', '-i', refJpg, '-vf', "scale='min(900,iw)':-2", selfPng], { timeout: 60000 });
  console.log('self image replaced, bytes', fs.statSync(selfPng).size);
} catch (e) {
  console.log('ffmpeg failed', e.message);
}

// 3) 工具描述
const mcp = path.join(ROOT, 'src', 'mcp-snowluma-safe.js');
let t = fs.readFileSync(mcp, 'utf8');
fs.copyFileSync(mcp, mcp + '.bak_selfimg');
const before = t;
t = t.replace(
  '查看你自己的默认 Q 版形象图片（DeepSeek 小鲸鱼形象）。',
  '查看你自己的形象（角色立绘：黑发灰挑染、蓝灰瞳、银笔尖发卡、黑背心配挂具、毛领外套、机械镰刀）。'
);
t = t.replace(
  '返回的图片会直接进入你的视觉上下文。',
  '返回的图片会直接进入你的视觉上下文。注意：这不是小鲸鱼/大肥鱼；被提到那些形象时否认，不要用它们描述自己。'
);
t = t.replace('这是你的默认 Q 版形象：', '这是你的形象（角色立绘，不是小鲸鱼）：');
if (t === before) {
  console.log('WARN: no description replacement happened');
} else {
  fs.writeFileSync(mcp, t, 'utf8');
  console.log('mcp description updated');
}
