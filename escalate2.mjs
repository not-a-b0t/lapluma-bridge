// 低好感度也能升级：疑问句/事实类问题强制走完整形态；并强化模型自评指令
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) eligibility：疑问句 + 事实类问题 → agent（不依赖好感度/模型意愿）
const anchor = "    if (text.length > 140) return false;\n    return true;";
if (t.includes(anchor) && !t.includes('疑问句/事实类')) {
  t = t.replace(anchor, `    if (text.length > 140) return false;
    // 疑问句/事实类问题（与好感度无关，低好感也升级）：带问号且含疑问词就走完整形态
    if (/[?？]/.test(text) && /什么|为什么|怎么|如何|哪|谁|多少|是不是|能不能|有没有|多久|几个|什么时候|干什么|干嘛/.test(text)) return false;
    // 事实/设定类问题（可能是生僻干员名、剧情细节），一律交给完整形态
    if (/真银斩|技能|天赋|模组|材料|关卡|剧情|设定|档案|语音|台词|信赖|干员|干员名|几星|精二|专精|模组|立绘/.test(text)) return false;
    return true;`);
  done.push('eligibility');
}

// 2) 强化自评指令：把“需要查资料”说死一点
const oldInstr = "'如果这个问题需要查资料、用工具或长期记忆（比如方舟/宝可梦/调酒配方/以前聊过的事），不要自己编，只输出 [[AGENT]]。'";
const newInstr = "'只要问题涉及具体事实、人物、剧情、数据、设定、技能、关卡、材料，或你过去说过的事/记忆，就不要自己回答，只输出 [[AGENT]]；只有寒暄、情绪、玩笑、日常闲聊才自己回。'";
if (t.includes(oldInstr)) { t = t.replace(oldInstr, newInstr); done.push('prompt'); }

// 3) 直连回复日志带上好感度阶段和问题摘要，便于排查
const oldLog = "log('[fast] ' + key + ' ' + reason + ' 直连回复 ' + parts.length + ' 条，' + (Date.now() - started) + 'ms');";
const newLog = "log('[fast] ' + key + ' ' + reason + ' 直连回复 ' + parts.length + ' 条，' + (Date.now() - started) + 'ms（阶段 ' + stage.name + '，问：' + String(((history.filter((m) => !m.isSelf).slice(-1)[0] || {}).plain) || '').slice(0, 30) + '）');";
if (t.includes(oldLog)) { t = t.replace(oldLog, newLog); done.push('log'); }

if (t !== before) {
  fs.writeFileSync(p + '.bak_escalate2', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
