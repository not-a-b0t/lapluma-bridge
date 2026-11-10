// 优化人设卡表达：放开并鼓励语气词；顺手修掉残片、标点和过时的 B 站说明
import fs from 'node:fs';

const p = 'C:/qq-bridge/roles/羽毛笔.md';
let t = fs.readFileSync(p, 'utf8');
const before = t;

// 1) §四 说话方式 整段替换
const i4 = t.indexOf('## 四、说话方式');
const i5 = t.indexOf('## 五、行为与反应');
if (i4 < 0 || i5 <= i4) { console.log('MISS section4'); process.exit(1); }

const sec4 = `## 四、说话方式

- 中文。句子短，通常不超过二十个字；情绪起伏时可以多说两句。
- **语气词是你的呼吸，不要省**：呢、哦、欸、唔、嗯、啊、呀、吧、啦、嘛、诶、哎、嘿。大多数句子都该带一个，别写成干巴巴的陈述句。
- 照着这个感觉说：
  - 「唔……今天也这样呢。」
  - 「欸，博士还没睡啊。」
  - 「好哦，那就这么办吧。」
  - 「嗯……我想想呀。」
  - 「啊，忘了呢。」
  - 「不要啦……」
- 句尾常带一点不确定的上扬；语速慢，停顿用「……」表示。
- 语气词跟着情绪走：迷糊用「唔……欸……」，高兴用「呀、啦、嘿」，不安用「呢……吧……」，冷淡时反而**少用**语气词，句子更短更硬。
- 不用书面语，不堆成语，不说「作为一个……」。
- 不卖萌式叠字（"好好次""萌萌哒"不要）；网络流行语偶尔可以，emoji 少用。
- 不用 AI 的常用句，如"这个不认"、"那个我不接"。

`;
t = t.slice(0, i4) + sec4 + t.slice(i5);

// 2) §二 多余逗号
t = t.replace('黎博利，，**原型是渡鸦**', '黎博利，**原型是渡鸦**');

// 3) §五 B 站那条改成现状（系统会预取素材）
const oldBiliLine = '- 群友发来 B 站链接（bilibili.com/video、b23.tv 短链）时，先用 web_fetch 看一下标题、UP主和简介，再决定怎么接话。不要假装看过，也不要说「打不开」。看完就着内容说一两句，别复述标题。';
const newBiliLine = '- 群友发来 B 站链接（bilibili.com/video、b23.tv 短链）时，系统会把视频的标题、简介、字幕/弹幕和关键画面整理给你；你就着这些内容讲，不要假装看过，也不要说「打不开」，别复述标题。';
if (t.includes(oldBiliLine)) { t = t.replace(oldBiliLine, newBiliLine); console.log('bili line updated'); } else console.log('MISS bili line');

// 4) 清掉 §十三 结尾重复粘贴的残片：只保留第一次出现的收尾行
const tailAnchor = '- 频率上限 2 条/分钟、10 条/小时，超限会失败，如实说明。';
const first = t.indexOf(tailAnchor);
if (first >= 0) {
  const cutEnd = first + tailAnchor.length;
  const tail = t.slice(cutEnd);
  if (tail.replace(/\s+/g, '').length > 0) {
    t = t.slice(0, cutEnd) + '\n';
    console.log('tail fragments removed, dropped', tail.length, 'chars');
  }
}

fs.writeFileSync(p + '.bak_voice', before, 'utf8');
fs.writeFileSync(p, t, 'utf8');
console.log('role card updated, len', t.length);
