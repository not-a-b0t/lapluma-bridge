// 从线上 bridge.js 提取 looksLikeMetaThinkingV2 并跑样本，验证过滤规则（不产生任何 QQ 消息）
import fs from 'node:fs';

const src = fs.readFileSync('C:/qq-bridge/src/bridge.js', 'utf8');
const m1 = src.match(/const META_THINKING_MARKERS = \[[^\]]*\];/);
const m2 = src.match(/function looksLikeMetaThinkingV2\(text\) \{[\s\S]*?\n  \}/);
if (!m1 || !m2) { console.log('EXTRACT_FAIL'); process.exit(1); }
const code = m1[0] + '\n' + m2[0] + '\nreturn looksLikeMetaThinkingV2;';
const fn = new Function(code)();

const cases = [
  ['用户在生气之后突然问配电脑配置。这是常识性问题，应该直接给能用的答案。但角色话少，温度偏冷。需要给具体配置建议但短。', true],
  ['她不会长篇大论。但对方明确要求配电脑配置，需要给具体可用的。要保持简短但有用。', true],
  ['嗯。', false],
  ['那我去捞你。', false],
  ['博士会自己游上来。', false],
  ['你要我帮你配吗？', false],
  ['对方说了什么，我没听清。', false],
  ['……说完整。', false]
];
let pass = 0;
for (const [text, want] of cases) {
  const got = fn(text);
  const ok = got === want;
  if (ok) pass += 1;
  console.log((ok ? 'PASS' : 'FAIL') + ' got=' + got + ' want=' + want + ' | ' + text.slice(0, 40));
}
console.log('total ' + pass + '/' + cases.length);
