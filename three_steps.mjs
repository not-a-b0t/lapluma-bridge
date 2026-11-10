// 三步走（不重启）：私聊走快速通道 / 放宽上限 / 限制回合工具步数
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 私聊也进快速通道
const a1 = "if (!/^(atMention|nameMention|question)/.test(String(reason ?? ''))) return false;";
if (t.includes(a1)) {
  t = t.replace(a1, "if (!/^(atMention|nameMention|question|private)/.test(String(reason ?? ''))) return false;");
  done.push('private-allowed');
}

// 2) 放宽字符上限（代码兜底 200 → 400）
const a2 = "if (text.length > (Number(cfg.socialV2?.fastReply?.maxChars) || 200)) return false;";
if (t.includes(a2)) {
  t = t.replace(a2, "if (text.length > (Number(cfg.socialV2?.fastReply?.maxChars) || 400)) return false;");
  done.push('maxchars-fallback');
}

// 3) 放宽过于宽泛的关键词（找/做个/来一句/放一首 之类容易误杀闲聊）
const a3 = "|画|图|头像|壁纸|立绘|自拍|照片|拍照|生成|做一?[个张份]|来一?[首段句]|放一?[首段]|点歌|听你唱|唱|歌|语音|视频|链接|搜|查|找|翻译|资料|剧情|档案|技能|干员|宝可梦|精灵|调酒|鸡尾酒|咒术|邦邦|记得|上次|之前说|聊过|好感|记忆/";
const n3 = "|画|图|头像|壁纸|立绘|自拍|照片|拍照|生成|点歌|听你唱|唱|歌|语音|视频|链接|搜|查|翻译|资料|剧情|档案|技能|干员|宝可梦|精灵|调酒|鸡尾酒|咒术|邦邦|记得|上次|之前说|聊过|好感|记忆/";
if (t.includes(a3)) { t = t.replace(a3, n3); done.push('keywords-relaxed'); } else console.log('MISS keyword list');

// 4) 私聊措辞：把“叫你”改成“给你发消息”
const a4 = "'现在有人' + (reason.startsWith('atMention') ? '@你' : '叫你') + '，你要回一条。";
const n4 = "'现在' + (reason.startsWith('private') ? '对方给你发消息' : (reason.startsWith('atMention') ? '有人 @你' : '有人叫你')) + '，你要回一条。";
if (t.includes(a4)) { t = t.replace(a4, n4); done.push('private-wording'); } else console.log('MISS wording');

// 5) 回合纪律：加工具调用上限
const a5 = "睡觉前才做观察，观察一次就够。";
if (t.includes(a5) && !t.includes('最多 6 次工具调用')) {
  t = t.replace(a5, a5 + "每回合最多 6 次工具调用（读消息、发送、等待都算），到 6 次就收尾，别一直加。");
  done.push('tool-cap-prompt');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_three_steps', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('bridge patches:', done.join(', ') || '(none)');

// 6) 配置：maxChars 400；关掉低价值工具缩小 schema
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.socialV2.fastReply = { ...(cfg.socialV2.fastReply || {}), maxChars: 400 };
cfg.socialV2.tools = { ...(cfg.socialV2.tools || {}) };
for (const k of ['getForwardMsg', 'getSelfImage', 'collectSticker', 'sendPoke', 'listStickers']) {
  cfg.socialV2.tools[k] = false;
}
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config: maxChars=400, disabled tools:', ['getForwardMsg', 'getSelfImage', 'collectSticker', 'sendPoke', 'listStickers'].join(','));
