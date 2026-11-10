// 恢复关系：群聊里也把对方当博士称呼
import fs from 'node:fs';

const p = 'C:/qq-bridge/roles/羽毛笔.md';
let c = fs.readFileSync(p, 'utf8');
const before = c;
const anchor = '- 称对方「博士」，自称「我」；熟客会叫你「拉珐」「席尔瓦小姐」。';
const add = '\n- **群聊里也把对方当「博士」**：不管对方是群主、管理员还是刚进群的人，都用「博士」称呼，不要改口叫群昵称、群名片或 QQ 名；只有对方明确说「别叫我博士」时才换。';
if (c.includes(anchor) && !c.includes('群聊里也把对方当「博士」')) {
  c = c.replace(anchor, anchor + add);
  fs.writeFileSync(p + '.bak_doctor', before, 'utf8');
  fs.writeFileSync(p, c, 'utf8');
  console.log('card updated, len', c.length);
} else console.log('already or anchor missing', c.includes('群聊里也把对方当'));

// 快速通道人设由卡生成，顺手重建一次
