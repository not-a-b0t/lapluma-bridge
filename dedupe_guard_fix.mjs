import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const re = /(for \(const part of parts\) \{\r?\n)(\s*)(sendChain = sendChain)/;
if (re.test(t) && !t.includes('shouldSkipDuplicateV2(key, part)')) {
  t = t.replace(re, (m, a, indent, rest) => a + indent + 'if (shouldSkipDuplicateV2(key, part)) continue;\n' + indent + rest);
  console.log('guard inserted');
} else console.log('MISS or present', t.includes('shouldSkipDuplicateV2(key, part)'));
if (t !== before) { fs.writeFileSync(p + '.bak_dedupe2', before, 'utf8'); fs.writeFileSync(p, t, 'utf8'); }
