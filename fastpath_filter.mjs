// 快速通道排除“明显需要工具”的短句（画图/语音/唱歌/搜索/查/链接/视频）
import fs from 'node:fs';

const bridge = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(bridge, 'utf8');
const before = t;
const old = "    if (/https?:\\/\\/|b23\\.tv|BV[0-9A-Za-z]{10}|bilibili\\.com/i.test(text)) return false;";
const neu = old + "\n    // 明显要工具的，交给 agent（画图/语音/唱歌/搜索/查资料/视频）\n    if (/画|自拍|立绘|语音|唱|歌|视频|链接|搜一下|搜搜|查一下|帮我查|百度|翻译/.test(text)) return false;";
if (t.includes(old)) { t = t.replace(old, neu); console.log('exclusions added'); } else console.log('MISS');
if (t !== before) fs.writeFileSync(bridge, t, 'utf8');
