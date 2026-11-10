// 对线上 C:\qq-bridge\src\bridge.js 应用两处补丁（备份 + 精确锚点替换 + 校验）
// 用法：node tmp-patch.mjs [--dry]
// 只改这三段，不做其它改动；锚点不唯一就整体中止，不写文件。
import fs from 'node:fs';
import crypto from 'node:crypto';

const FILE = 'C:/qq-bridge/src/bridge.js';
const dry = process.argv.includes('--dry');
let src = fs.readFileSync(FILE, 'utf8');
const before = crypto.createHash('sha256').update(src).digest('hex');

// ---------- 锚点 A：reserved2 文本兜底 ----------
const A_OLD = [
  "                } else if (currentMode === 'reserved2') {",
  "                  log(`[reserved2] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);",
  "                  appendActivity(`${key} [reserved2] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);"
].join('\n');

const A_NEW = [
  "                } else if (currentMode === 'reserved2') {",
  "                  // 走到这里说明本回合没有通过工具发出任何消息：文本直接兜底发出去，避免整段回复被吞。",
  "                  const fallback = planSocialTimeline(plain, cfg.social).main.slice(0, 2).filter((s) => s && s.trim());",
  "                  if (fallback.length) {",
  "                    log('[reserved2] 文本兜底发送 (' + key + ') ' + fallback.length + ' 条：' + plain.slice(0, 60));",
  "                    appendActivity(key + ' [reserved2] 文本兜底发送：' + plain.slice(0, 80) + (plain.length > 80 ? '…' : ''));",
  "                    if (fallback.length > 1) await sendBurstToQQ(key, fallback, cfg.social);",
  "                    else await sendToQQ(key, fallback[0]);",
  "                    const fb = socialState(key);",
  "                    fb.lastActiveMessageAt = Date.now();",
  "                    fb.lastAiReplyAt = Date.now();",
  "                  } else {",
  "                    log(`[reserved2] AI 内部输出（不自动转发）(${key}): ${plain.slice(0, 80)}`);",
  "                    appendActivity(`${key} [reserved2] AI 内部输出：${plain.slice(0, 80)}${plain.length > 80 ? '…' : ''}`);",
  "                  }"
].join('\n');

// ---------- 锚点 B：fast 通道过滤 ----------
const B_OLD = "    const parts = out.split(/\\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 2);";
const B_NEW = [
  "    const rawParts = out.split(/\\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 2);",
  "    // fast 通道没有 reasoning 分离：模型偶尔把「该怎么回」的自我分析写进正文。",
  "    // 命中两个以上元叙述特征就判为思考过程，丢弃并回退 agent 重写，绝不发到 QQ。",
  "    const parts = rawParts.filter((p) => !looksLikeMetaThinkingV2(p));",
  "    if (rawParts.length && !parts.length) {",
  "      log('[fast] ' + key + ' 输出疑似思考过程，已丢弃并回退 agent');",
  "      return false;",
  "    }"
].join('\n');

// ---------- 锚点 C：插入判定函数 ----------
const C_OLD = "  async function fastReplyV2(key, reason) {";
const C_NEW = [
  "  // 判断一段快速通道输出是不是「思考过程」而不是要说的话：只数不同的元叙述特征，命中 >=2 才算。",
  "  const META_THINKING_MARKERS = ['用户', '对方', '角色', '人设', '温度', '字数', '保持简短', '不能太长', '需要给', '应该给', '直接给', '这是常识', '话少'];",
  "  function looksLikeMetaThinkingV2(text) {",
  "    const s = String(text || '').trim();",
  "    if (!s) return true;",
  "    let hits = 0;",
  "    for (const m of META_THINKING_MARKERS) if (s.includes(m)) hits += 1;",
  "    return hits >= 2;",
  "  }",
  "",
  C_OLD
].join('\n');

function countOcc(hay, needle) {
  let n = 0, i = 0;
  for (;;) {
    const p = hay.indexOf(needle, i);
    if (p < 0) break;
    n += 1; i = p + 1;
  }
  return n;
}

const checks = [['A', A_OLD], ['B', B_OLD], ['C', C_OLD]].map(([tag, s]) => [tag, countOcc(src, s)]);
console.log('anchors:', JSON.stringify(checks));
if (checks.some(([, n]) => n !== 1)) {
  console.log('ABORT: anchor not unique, nothing written');
  process.exit(1);
}

let out = src.split(A_OLD).join(A_NEW);
out = out.split(B_OLD).join(B_NEW);
out = out.split(C_OLD).join(C_NEW);

const emitIdx = process.argv.indexOf('--emit');
if (emitIdx > 0 && process.argv[emitIdx + 1]) {
  fs.writeFileSync(process.argv[emitIdx + 1], out, 'utf8');
  console.log('EMIT ok ->', process.argv[emitIdx + 1], out.length, 'chars');
  process.exit(0);
}

if (dry) {
  console.log('DRY RUN ok. would write', out.length, 'chars (was', src.length, ')');
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = FILE + '.bak-selfcheck-' + stamp;
fs.copyFileSync(FILE, bak);
fs.writeFileSync(FILE, out, 'utf8');
const after = crypto.createHash('sha256').update(fs.readFileSync(FILE)).digest('hex');
console.log('backup:', bak);
console.log('sha256_before:', before);
console.log('sha256_after :', after);
console.log('bytes:', src.length, '->', out.length);
