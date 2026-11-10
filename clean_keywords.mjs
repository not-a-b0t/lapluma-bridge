// 去掉唤醒关键词里 deepseek / 鲸鱼娘 相关，只保留角色名与通用触发
import fs from 'node:fs';

const KEEP = ['羽毛笔', '拉珐', '席尔瓦', '在吗'];
const BAN = /deepseek|deep\s*seek|^ds$|d老师|d指导|d师傅|深度求索|小鲸鱼|大肥鱼|鲸鱼|^r1$|v3|v4/i;

const cfgPath = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
cfg.socialV2.mustReplyKeywords = KEEP;
if (cfg.socialV2.wake) cfg.socialV2.wake.recommendedKeywords = KEEP;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config keywords ->', JSON.stringify(KEEP));

const socialPath = 'C:/qq-bridge/state/social-v2.json';
const social = JSON.parse(fs.readFileSync(socialPath, 'utf8'));
let changed = 0;
for (const [k, c] of Object.entries(social.conversations)) {
  const trg = c.wakeConfig && c.wakeConfig.triggers;
  if (!trg || !Array.isArray(trg.keywords)) continue;
  const before = trg.keywords.slice();
  const after = before.filter((x) => !BAN.test(String(x)));
  if (!after.length) after.push(...KEEP);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    trg.keywords = Array.from(new Set(after));
    changed += 1;
    console.log('cleaned', k, '->', JSON.stringify(trg.keywords));
  }
}
fs.writeFileSync(socialPath, JSON.stringify(social), 'utf8');
console.log('conversations changed:', changed);

// 代码默认值
const bridgePath = 'C:/qq-bridge/src/bridge.js';
let src = fs.readFileSync(bridgePath, 'utf8');
const line = "      mustReplyKeywords: ['deepseek', '小鲸鱼', '大肥鱼', '鲸鱼', 'd指导', '在吗'],";
if (src.includes(line)) {
  src = src.replace(line, "      mustReplyKeywords: ['羽毛笔', '拉珐', '席尔瓦', '在吗'],");
  fs.writeFileSync(bridgePath, src, 'utf8');
  console.log('bridge default updated');
} else {
  console.log('WARN: bridge default line not found');
}
