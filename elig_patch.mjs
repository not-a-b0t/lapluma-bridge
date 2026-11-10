import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const anchor = "    if (/https?:\\/\\/|b23\\.tv|BV[0-9A-Za-z]{10}|bilibili\\.com/i.test(text)) return false;\n    return true;";
if (t.includes(anchor) && !t.includes('明日方舟|宝可梦')) {
  t = t.replace(anchor, "    if (/https?:\\/\\/|b23\\.tv|BV[0-9A-Za-z]{10}|bilibili\\.com/i.test(text)) return false;\n" +
    "    // 明显要工具/资料/记忆的，交给完整形态\n" +
    "    if (/画|自拍|立绘|语音|唱|歌|视频|链接|搜|查|翻译|明日方舟|方舟|干员|宝可梦|精灵|调酒|鸡尾酒|咒术|邦邦|剧情|档案|记得|上次|之前说|聊过|好感|记忆/.test(text)) return false;\n" +
    "    if (text.length > 140) return false;\n    return true;");
  console.log('eligibility patched');
} else console.log('MISS or applied');
if (t !== before) fs.writeFileSync(p, t, 'utf8');
