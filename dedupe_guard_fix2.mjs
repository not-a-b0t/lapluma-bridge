import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
if (t.includes('if (shouldSkipDuplicateV2(')) { console.log('already inserted'); }
else {
  const re = /(for \(const part of parts\) \{\r?\n)(\s*)(sendChain = sendChain)/;
  if (re.test(t)) {
    t = t.replace(re, (m, head, indent, rest) => head + indent + 'if (shouldSkipDuplicateV2(key, part)) continue;\n' + indent + rest);
    fs.writeFileSync(p + '.bak_dedupe3', before, 'utf8');
    fs.writeFileSync(p, t, 'utf8');
    console.log('inserted');
  } else console.log('MISS loop');
}
