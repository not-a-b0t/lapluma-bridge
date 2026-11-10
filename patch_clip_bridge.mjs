// 给 bridge 的 sing 增加“片段”模式：sing:歌名|片段 -> 截取原曲人声用 RVC 换成她的音色
import fs from 'node:fs';
const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const rep = (a, b) => {
  if (!t.includes(a)) { console.log('MISS:', a.slice(0, 60)); return false; }
  t = t.replace(a, b); return true;
};

rep("      let song = '';", "      let song = '';\n      let clip = false;");
rep("        if (m) { song = m[1].trim(); spoken = m[2].trim(); }",
    "        if (m) { song = m[1].trim(); spoken = m[2].trim(); }\n        if (/^(片段|clip|片段版)$/i.test(spoken.trim())) { clip = true; spoken = ''; }");
rep("mode: voiceMode, song });", "mode: voiceMode, song, clip });");
rep("async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc, mode = 'tts', song = '' } = {}) {",
    "async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc, mode = 'tts', song = '', clip = false } = {}) {");
rep("    if (!say) throw new Error(`${mode}: 后面要跟要说的话`);",
    "    if (!say && !clip) throw new Error(`${mode}: 后面要跟要说的话`);");
rep("        body: JSON.stringify(song ? { text: say, song } : { text: say }),",
    "        body: JSON.stringify(song ? { text: say, song, clip } : { text: say }),");

if (t !== before) {
  fs.writeFileSync(p + '.bak_clip', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('bridge patched');
} else {
  console.log('no change');
}
