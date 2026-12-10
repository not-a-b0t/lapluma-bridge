// 检索评测：拿一批“群里真实会问的话”跑一遍，人工看排序对不对。
// 不是单元测试（没有 ground truth 数据集），是调参/回归时的观察工具：
//   node scripts/eval-cocktail-kb.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadKB } from '../src/cocktail-kb.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const kb = loadKB(path.resolve(__dirname, '..', 'data', 'cocktail-kb.json'));

const queries = [
  '玛格丽特怎么调',
  '有没有金汤力的配方',
  'mojito',
  '内格罗尼配方',
  '@羽毛笔 帮我推个适合夏天的清爽鸡尾酒',
  '伏特加能调什么',
  '金酒做基酒的经典鸡尾酒',
  '无酒精的鸡尾酒推荐',
  'old fashioned 做法',
  '浓缩咖啡做的酒',
  '蛋清 摇和 的酒',
  '威士忌酸',
  'bloody mary',
  '长岛冰茶 度数高吗',
  '推荐一个甜的',
  '用君度的酒',
  '菠萝汁 朗姆',
];

for (const q of queries) {
  const r = kb.search(q, { limit: 3 });
  console.log(`\n■ ${q}\n  kind=${r.kind}`);
  for (const item of r.results) {
    console.log(`   - ${item.name}${item.zh ? ` (${item.zh})` : ''}  [${item.category} / ${item.glass}]`);
    console.log(`     ${item.ingredients.slice(0, 5).join(' · ')}`);
  }
  if (!r.results.length) console.log('   （无结果）');
}
