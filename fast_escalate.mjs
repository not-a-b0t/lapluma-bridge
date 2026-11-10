// 1) 快速通道主动升级：需要资料/工具/记忆时输出 [[AGENT]] → 交给完整形态
// 2) agent 回合结束 → 记录快速通道待命
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1a)  eligibility 增加“需要工具/记忆”的关键词与长度判断
const anchor1 = "    if (/画|自拍|立绘|语音|唱|歌|视频|链接|搜一下|搜搜|查一下|帮我查|百度|翻译/.test(text)) return false;";
if (t.includes(anchor1) && !t.includes('明日方舟|宝可梦')) {
  t = t.replace(anchor1, anchor1 + `
    // 需要资料库/记忆/工具的问题，直接交给完整形态，避免快速通道瞎编
    if (/明日方舟|方舟|干员|宝可梦|精灵|调酒|鸡尾酒|咒术|邦邦|剧情|档案|技能|信赖|记得|上次|之前说|聊过|好感|记忆|你知不知道/.test(text)) return false;
    if (text.length > 140) return false;`);
  done.push('eligibility');
}

// 1b) 提示词里加“不会就举手”的约定
const anchor2 = "'只输出要发的话本身，最多两条，每条一行。'";
if (t.includes(anchor2) && !t.includes('[[AGENT]]')) {
  t = t.replace(anchor2, "'如果这个问题需要查资料、用工具或长期记忆（比如方舟/宝可梦/调酒配方/以前聊过的事），不要自己编，只输出 [[AGENT]]。', " + anchor2);
  done.push('prompt');
}

// 1c) 检测标记 → 回退 agent
const anchor3 = "    if (!out) { log('[fast] 空回复，回退 agent'); return false; }";
if (t.includes(anchor3) && !t.includes('escalate')) {
  t = t.replace(anchor3, anchor3 + `
    if (/\\[\\[AGENT\\]\\]/.test(out)) { log('[fast] 判断需要完整形态（资料/工具/记忆），升级到 agent'); return false; }`);
  done.push('detect');
}

// 2) 回合结束时记录“快速通道待命”
const anchor4 = `    if (ended) {
      // 回合正常收尾：collector 立刻释放。v2TurnStartAt 留给调用方（无行动判定要用它），
      // 调用方在 \`if (ended)\` 分支里用完再删。
      collectors.delete(sessionId);`;
if (t.includes(anchor4) && !t.includes('切回快速通道待命')) {
  t = t.replace(anchor4, anchor4 + `
      try {
        const standbyKey = reverse.get(sessionId);
        if (standbyKey) {
          const stb = getSocialV2State(standbyKey);
          stb.fastStandbyAt = Date.now();
          saveSocialV2State();
          log('[fast] ' + standbyKey + ' 回合结束，切回快速通道待命');
        }
      } catch {}`);
  done.push('standby');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_escalate', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
