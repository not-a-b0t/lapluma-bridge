// 修复：她在群里“抢答” @ 别人的问题（如 @超级大肥鱼 …）。
// 规则：消息 @ 了别人且没 @ 她、也没提她名字 → 不用关键词/提问/概率触发。
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

const anchor = `    if (tr.nameMention && selfNickname) {`;
if (t.includes(anchor) && !t.includes('atOther')) {
  t = t.replace(anchor, `    // 这条消息 @ 的是别人（不是她）时，后面所有“泛触发”都不该生效：她在旁边听着就行
    const atSegs = Array.isArray(event?.message) ? event.message.filter((seg) => seg?.type === 'at') : [];
    const atMe = atSegs.some((seg) => String(seg.data?.qq) === String(event?.self_id ?? ''));
    const atOther = atSegs.some((seg) => String(seg.data?.qq) !== String(event?.self_id ?? ''));
` + anchor);
  done.push('atOther');
}

const anchor2 = `    if (Array.isArray(tr.keywords) && tr.keywords.length) {`;
if (t.includes(anchor2) && !t.includes('atOther && !atMe')) {
  t = t.replace(anchor2, `    if (atOther && !atMe) return null;
` + anchor2);
  done.push('guard');
}

if (t !== before) {
  fs.writeFileSync(p + '.bak_atother', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('bridge patches:', done.join(', ') || '(none)');

// 关键词里去掉“在吗”（太泛：“大肥鱼在吗”也会叫醒她）
const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
const clean = (arr) => (Array.isArray(arr) ? arr.filter((k) => String(k) !== '在吗') : arr);
cfg.socialV2.mustReplyKeywords = clean(cfg.socialV2.mustReplyKeywords);
if (cfg.socialV2.wake) cfg.socialV2.wake.recommendedKeywords = clean(cfg.socialV2.wake.recommendedKeywords);
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config keywords:', JSON.stringify(cfg.socialV2.mustReplyKeywords));

const sp = 'C:/qq-bridge/state/social-v2.json';
const j = JSON.parse(fs.readFileSync(sp, 'utf8'));
let n = 0;
for (const [, c] of Object.entries(j.conversations)) {
  const tr = c.wakeConfig && c.wakeConfig.triggers;
  if (tr && Array.isArray(tr.keywords) && tr.keywords.includes('在吗')) {
    tr.keywords = tr.keywords.filter((k) => k !== '在吗');
    n += 1;
  }
}
fs.writeFileSync(sp, JSON.stringify(j), 'utf8');
console.log('conversations cleaned:', n);
