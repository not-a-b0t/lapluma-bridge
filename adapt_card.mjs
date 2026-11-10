// 适配被重排过的角色卡：章节改名后重新指定“快速通道要剔除的节”
import fs from 'node:fs';

const sp = 'C:/qq-bridge/sync_fast_persona.mjs';
let s = fs.readFileSync(sp, 'utf8');
const before = s;

// 把旧的按节名剔除，换成新节名（幂等：先清掉旧行再加新行）
const oldDrops = [
  "card = dropSection(card, '## 十、声音', '## 十一、');",
  "card = dropSection(card, '## 十三、语音', '## 十四、');",
  "card = dropSection(card, '## 十四、听语音', '## 十五、');",
  "card = dropSection(card, '## 十六、关于你自己', null);",
];
for (const line of oldDrops) s = s.split('\n').filter((l) => l.trim() !== line.trim()).join('\n');

const marker = "card = dropSection(card, '## 九、声音与语音', '## 十、');";
if (!s.includes("## 九、声音与语音")) {
  s = s.replace("// 2) 去掉提到工具/文件/链接的单行", `// 1b) 剔除工具相关的节
card = dropSection(card, '## 九、声音与语音', '## 十、');
card = dropSection(card, '## 十、群聊与特殊场景', '## 十一、');
card = dropSection(card, '## 十一、关于你自己', null);

// 2) 去掉提到工具/文件/链接的单行`);
  console.log('sync drops updated');
} else console.log('already updated');

if (s !== before) fs.writeFileSync(sp, s, 'utf8');

// 角色卡：把 §十六 改成 §十一（卡已被重排成 10 节）
const cp = 'C:/qq-bridge/roles/羽毛笔.md';
let c = fs.readFileSync(cp, 'utf8');
if (c.includes('## 十六、关于你自己')) {
  c = c.replace('## 十六、关于你自己（资料优先，不许编）', '## 十一、关于你自己（资料优先，不许编）');
  fs.writeFileSync(cp, c, 'utf8');
  console.log('card section renumbered to 11');
}

// bridge：扩展事实类关键词
const bp = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(bp, 'utf8');
const ob = t;
t = t.replace('|几星|精二|专精|模组|立绘/', '|几星|精二|专精|模组|立绘|人设|外貌|外观|经历|身世|父亲|潘乔|龙舌兰|多索雷斯|玻利瓦尔|罗德岛|密录|你叫什么/');
if (t !== ob) { fs.writeFileSync(bp + '.bak_selfkw2', ob, 'utf8'); fs.writeFileSync(bp, t, 'utf8'); console.log('bridge keywords extended'); } else console.log('MISS bridge fact rule');
