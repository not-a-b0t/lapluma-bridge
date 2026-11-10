// 更新 qq_send_voice 的描述：补充“片段唱歌”模式
import fs from 'node:fs';
const p = 'C:/qq-bridge/src/mcp-snowluma-safe.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const oldA = '② `sing:歌名|歌词` 或 `sing:歌词`——现场按该歌的旋律唱一小段（真的有音调，音色是她，约 8~15 秒；歌词 15~40 字最自然，太长会重复同一段旋律）；可用歌名：雨爱 / 晴天 / 朋友的酒 / 兰亭序 / 给我一首歌的时间';
const newA = '② `sing:歌名|歌词` 或 `sing:歌词`——用她的音色现唱一小段（音高移植，约 8~15 秒）；③ `sing:歌名|片段`——**截取原曲 20 秒副歌，用 RVC 换成她的音色**（旋律和咬字都是原曲的，效果最好，约 20~40 秒出结果）；可用歌名：雨爱 / 晴天 / 朋友的酒 / 兰亭序 / 给我一首歌的时间 / 告白气球 / 风雨无阻 / 鸳鸯戏(超级爆爆回) / 热爱105度的你';
if (t.includes(oldA)) { t = t.replace(oldA, newA); console.log('desc A updated'); } else { console.log('desc A missing'); }

const oldB = '要唱指定的歌：`sing:晴天`（直接点播已经换声好的整首成品）或 `sing:歌名|歌词`（按该歌的旋律现场唱一小段，有音调）';
const newB = '要唱指定的歌：`sing:晴天`（点播整首换声成品）、`sing:晴天|片段`（截取原曲副歌换成她的音色，推荐）、`sing:歌名|歌词`（按旋律现唱一小段）';
if (t.includes(oldB)) { t = t.replace(oldB, newB); console.log('desc B updated'); } else { console.log('desc B missing'); }

if (t !== before) {
  fs.writeFileSync(p + '.bak_clip', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('mcp updated');
} else console.log('no change');
