// 更新角色卡 §十三 唱歌规则 + 工具描述，说明三种唱法和曲库
import fs from 'node:fs';

// 1) 角色卡
const card = 'C:/qq-bridge/roles/羽毛笔.md';
let c = fs.readFileSync(card, 'utf8');
const oldBlock = `- 被要求「唱首歌 / 唱一句 / 来段歌」时，用 \`qq_send_voice(voice="sing:歌词")\` 唱，不要用 tts 念歌词——念出来的不是唱。歌词挑一两句就行，别整首。
- 现在能唱的旋律只有语音库中存在的歌单，在对方点歌时如果不在曲库中可以明确拒绝。`;
const newBlock = `- 被要求「唱首歌 / 唱一句 / 来段歌」时，按这三种方式选：
  - **点整首**：\`sing:晴天\`、\`sing:兰亭序\`、\`sing:鸳鸯戏\`、\`sing:雨爱\`——语音库里有换声成品，直接播。
  - **截一段（推荐）**：\`sing:晴天|片段\`——系统自动挑原曲里最响的 15~20 秒，用你的音色唱出来，音准最好。
  - **现唱指定词**：\`sing:歌名|歌词\`——按旋律移植，音准一般，只在对方坚持要听这句词时用。
- 曲库里没有的歌，老实说不会；别硬唱、别用 tts 念歌词。
- 已有成品：晴天 / 兰亭序 / 鸳鸯戏(超级爆爆回) / 雨爱 / 朋友的酒 / 给我一首歌的时间 / 告白气球 / 风雨无阻 / 热爱105度的你。`;
if (c.includes(oldBlock)) {
  c = c.replace(oldBlock, newBlock);
  fs.writeFileSync(card + '.bak_sing', c.replace(newBlock, oldBlock), 'utf8');
  fs.writeFileSync(card, c, 'utf8');
  console.log('card updated');
} else console.log('MISS card block');

// 2) 工具描述
const mcp = 'C:/qq-bridge/src/mcp-snowluma-safe.js';
let m = fs.readFileSync(mcp, 'utf8');
const oldB = '要唱指定的歌：`sing:晴天`（点播整首换声成品）、`sing:晴天|片段`（截取原曲副歌换成她的音色，推荐）、`sing:歌名|歌词`（按旋律现唱一小段）';
const newB = '要唱指定的歌：`sing:晴天` / `sing:雨爱` / `sing:兰亭序` / `sing:鸳鸯戏`（点播整首换声成品）；`sing:歌名|片段`（自动截原曲最响的一段换成她的音色，音准最好，推荐）；`sing:歌名|歌词`（按旋律现唱一小段，音准一般）';
if (m.includes(oldB)) { m = m.replace(oldB, newB); console.log('mcp B updated'); } else console.log('MISS mcp B');
const oldA = '③ `sing:歌名|片段`——**截取原曲 20 秒副歌，用 RVC 换成她的音色**（旋律和咬字都是原曲的，效果最好，约 20~40 秒出结果）；可用歌名：雨爱 / 晴天 / 朋友的酒 / 兰亭序 / 给我一首歌的时间 / 告白气球 / 风雨无阻 / 鸳鸯戏(超级爆爆回) / 热爱105度的你';
const newA = '③ `sing:歌名|片段`——**自动挑原曲里能量最高的 15~20 秒，用 RVC 换成她的音色**（旋律和咬字都是原曲的，音准最好，约 20~40 秒出结果）；已有成品：晴天 / 兰亭序 / 鸳鸯戏(超级爆爆回) / 雨爱 / 朋友的酒 / 给我一首歌的时间 / 告白气球 / 风雨无阻 / 热爱105度的你';
if (m.includes(oldA)) { m = m.replace(oldA, newA); console.log('mcp A updated'); } else console.log('MISS mcp A');
fs.writeFileSync(mcp, m, 'utf8');
console.log('done');
