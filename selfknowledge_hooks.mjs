// 1) 快速通道：人设/身世类问题一律升级完整形态（有资料库）
// 2) 快速通道人设生成时剔除 §十六（它讲的是工具调用）
import fs from 'node:fs';

// --- bridge keywords ---
const bp = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(bp, 'utf8');
const before = t;
const old = "if (/真银斩|技能|天赋|模组|材料|关卡|剧情|设定|档案|语音|台词|信赖|干员|干员名|几星|精二|专精|立绘/.test(text)) return false;";
const neu = "if (/真银斩|技能|天赋|模组|材料|关卡|剧情|设定|档案|语音|台词|信赖|干员|干员名|几星|精二|专精|立绘|人设|外貌|外观|经历|身世|父亲|潘乔|龙舌兰|多索雷斯|玻利瓦尔|罗德岛|密录|档案|你是谁来着|你叫什么/.test(text)) return false;";
if (t.includes(old)) { t = t.replace(old, neu); console.log('bridge keywords extended'); } else console.log('MISS bridge keywords');
if (t !== before) fs.writeFileSync(bp + '.bak_selfkw', before, 'utf8');
if (t !== before) fs.writeFileSync(bp, t, 'utf8');

// --- sync persona: 剔除 §十六 ---
const sp = 'C:/qq-bridge/sync_fast_persona.mjs';
let s = fs.readFileSync(sp, 'utf8');
const sbefore = s;
if (!s.includes('关于你自己')) {
  s = s.replace("card = dropSection(card, '## 十四、听语音', '## 十五、');", "card = dropSection(card, '## 十四、听语音', '## 十五、');\ncard = dropSection(card, '## 十六、关于你自己', null);");
  console.log('sync script updated');
} else console.log('sync script already drops section 16');
if (s !== sbefore) fs.writeFileSync(sp, s, 'utf8');
