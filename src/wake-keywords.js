// 唤醒关键词只应指向机器人本人。
//
// DeepSeek 时代的历史别名（角色卡早已改成「羽毛笔」）会把「聊模型/AI 话题」
// 误判成「叫机器人」：群里说「deepseek 真强」「AI 好用吗」都会把它唤醒。
// 这里集中维护必须剔除的旧别名；加载旧配置、旧会话状态和新增唤醒条件时都过一遍，
// 保证升级后无需手工清理 social-v2.json。
//
// 来源：GitHub PR #8 / #10（main 分支 src/bridge-config.js），移植到服务器版。

export const LEGACY_SELF_ALIAS_KEYWORDS = new Set([
  'deepseek', 'deepseek v3', 'deepseek r1', '小鲸鱼', '鲸鱼', '大肥鱼',
  '深度求索', 'ds', 'd老师', 'd指导', 'd师傅', 'ai',
]);

export function stripLegacyWakeKeywords(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const raw of value) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    if (LEGACY_SELF_ALIAS_KEYWORDS.has(text.toLowerCase())) continue;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

// 某个名字是不是旧别名（用于判断「机器人自己的显示名」是否还停留在 DeepSeek 时代）。
export function isLegacySelfAliasName(name) {
  const n = String(name ?? '').trim().toLowerCase();
  return Boolean(n) && LEGACY_SELF_ALIAS_KEYWORDS.has(n);
}
