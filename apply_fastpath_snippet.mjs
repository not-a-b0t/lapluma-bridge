import fs from 'node:fs';

const bridge = 'C:/qq-bridge/src/bridge.js';
const snippet = fs.readFileSync('C:/qq-bridge/fastpath_snippet.txt', 'utf8');
let t = fs.readFileSync(bridge, 'utf8');
const before = t;

if (t.includes('fastReplyEligibleV2')) {
  console.log('already patched');
} else {
  const anchor = '  function scheduleWakeV2(key, reason) {';
  if (!t.includes(anchor)) { console.log('MISS anchor'); process.exit(1); }
  t = t.replace(anchor, snippet);
  console.log('patched');
}

if (t !== before) {
  fs.writeFileSync(bridge + '.bak_fastpath2', before, 'utf8');
  fs.writeFileSync(bridge, t, 'utf8');
}
console.log('len', t.length);
