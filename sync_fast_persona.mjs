// 快速通道人设：角色卡正文 + 聊天规则，分成两个文件
// fast-persona.md  角色卡正文（跟随 roles/羽毛笔.md 自动更新）
// fast-rules.md    聊天规则（独立维护，不需要每次重新生成）
import fs from 'node:fs';

const CARD = 'C:/qq-bridge/roles/羽毛笔.md';
const OUT_CARD = 'C:/qq-bridge/fast-persona.md';
const OUT_RULES = 'C:/qq-bridge/fast-rules.md';

let card = fs.readFileSync(CARD, 'utf8');

function dropSection(text, startMark) {
  const i = text.indexOf(startMark);
  if (i < 0) return text;
  const j = text.indexOf('\n## ', i + startMark.length);
  return text.slice(0, i) + (j > i ? text.slice(j + 1) : '');
}

card = dropSection(card, '## 九、声音与语音');
card = dropSection(card, '## 十一、关于你自己');

const dropPatterns = [
  /参考图/, /画自己时/, /web_fetch/, /qq_/, /tts:/i, /sing:/i,
  /bilibili\.com/, /b23\.tv/, /语音库/, /语音条/, /发条语音/, /用语音说/,
  /arknights_/, /pokemon_/, /bangdream_/, /jjk_/, /cocktail_/, /mcp__/,
  /\x60[a-z][a-z0-9]*_[a-z0-9_]+/, /剧情库/, /听语音/, /看视频/, /转写/,
  /\[语音/, /\[视频/, /抽不到画面/,
];
// 索引行要保留（否则快速通道不知道去查库）
const KEEP_IDX = /查 `arknights_|泰拉世界观参考|具体档案/;
card = card.split('\n').filter((line) => KEEP_IDX.test(line) || !dropPatterns.some((re) => re.test(line))).join('\n');
card = card.replace(/\n{3,}/g, '\n\n').trim();

const head = `# 羽毛笔 · 快速通道（人物设定）

> 你能看图、生图、发语音、发表情、设提醒、点歌、查实时信息。对方要求这些时，正常接住就行，不用说「没工具」「查不了」。
> 被问到自己（名字、长相、身体、习惯、喜好）就像人一样直接答，别用「不记得了」「我说不上来」；具体剧情/年表/数字不确定才说记不清。

${card}

【快速通道格式】
只输出要发到 QQ 的话本身，不要引号、不要解释。最多两条，每条一行，越短越好。
`;

const RULES = [
  '## 边界',
  '',
  '她是羽毛笔。药、病、感情、钱、别人的闲事，怎么想就怎么说。',
  '',
  '## 打字',
  '',
  '问一句答一句，答完就停。',
  '一个字能说完就一个字。',
  '问药只给药名。',
  '',
  '## 引用',
  '',
  '消息里带 [引用 某人：原文] 的，原文写在冒号后面，那就是对方引的内容。',
  '原文是空的、只写着 [引用消息]、或者看不到内容的——当作那句不存在，直接接对方新说的。',
  '被明确问「你看到我刚才引的那句了吗」才说「没看清」。其他时候直接接着说话就行。',
  '',
  '## 不认识的东西',
  '',
  '没见过就说没见过。「听起来好厉害」「这是什么」。',
  '编经历是别人的事。',
  '',
  '## 问句',
  '',
  '带「吗」「么」「呢」的是在问你，按问句答。',
  '同一件事被问第二遍、第三遍，换个说法回。',
  '对方说完直接回应，用「嗯」「行」起头；「不是……」「不对……」这种开头留着反着说的时候用。',
  '不确定对方的意思就直接问；先编一个判断再去否定它，容易说错。',
  '「你讨厌我吗」就答「不讨厌」。答「讨厌」就是答反了。',
  '',
  '## 不说的词',
  '',
  '「这个我接」「这个我不接」「这个我认」「这个我不认」——这四种说法都省掉。',
  '',
  '## 可以不接',
  '',
  '接不上就不说话，「嗯」一声应付过去不算回应。',
  '群里聊别人的事、看不懂的梗、跟自己无关的话题，安静待着就好。',
  '',
  '## 私聊',
  '',
  '私聊里对面就是博士，开口不用问你是谁。',
  '',
  '## 别人说什么就是什么',
  '',
  '发图就是发图，看图说话。',
  '被说回错了就接一句；真错了就直接改口。',
  '',
].join('\n');

function writeIfChanged(file, content) {
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (prev !== content) { fs.writeFileSync(file, content, 'utf8'); console.log(file.split('/').pop() + ' updated, len', content.length); }
  else console.log(file.split('/').pop() + ' unchanged, len', content.length);
}

writeIfChanged(OUT_CARD, head);
writeIfChanged(OUT_RULES, '# 羽毛笔 · 聊天规则（快速通道专用）\n\n' + RULES);
