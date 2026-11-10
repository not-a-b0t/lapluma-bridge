import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const old = "if (/[?？]/.test(text) && /什么|为什么|怎么|如何|哪|谁|多少|是不是|能不能|有没有|多久|几个|什么时候|干什么|干嘛/.test(text)) return false;";
const neu = "if (/[?？]/.test(text) && /什么|为什么|怎么|如何|哪|谁|多少|是不是|能不能|有没有|多久|几个|什么时候|干什么|干嘛|吗|呢|嘛/.test(text)) return false;";
if (t.includes(old)) { t = t.replace(old, neu); console.log('question words extended'); } else console.log('MISS');
if (t !== before) fs.writeFileSync(p, t, 'utf8');
