// Sticker optimization: stop swallowing the text reply when a sticker keyword is mentioned.
// Remove the hard-coded "any 表情/斗图 mention -> random sticker only" branch and let the
// fast model produce text + an optional [[表情:N]] sticker. Guarantee at least one text line.
import fs from 'node:fs';

const file = process.argv[2] || 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(file, 'utf8');
const before = t;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function replaceOnce(name, re, repl) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  const matches = [...t.matchAll(new RegExp(re.source, flags))];
  if (matches.length !== 1) {
    console.error(`ANCHOR_${name}_COUNT=${matches.length}`);
    process.exit(2);
  }
  t = t.replace(re, repl);
}

// 1) Remove the hard-coded random-sticker branch.
replaceOnce(
  'remove-random-sticker-branch',
  /    \/\/ 「发个表情包」这类简单操作：快速通道直接发一张，不必进满血\r?\n    \{[\s\S]*?\r?\n    \}\r?\n(?=    const apiKey = fastProviderKeyV2\(\);)/,
  ''
);

// 2) Tell the fast model to answer with text first and optionally attach a sticker.
replaceOnce(
  'sticker-prompt',
  /(    const stickerChoices = fastStickerChoices\(\);\r?\n)(    const prompt = stickerChoices\.length \? userPrompt \+ "\\n\\n" \+ fastStickerHintText\(stickerChoices\) : userPrompt;\r?\n)/,
  `$1    const stickerAskLine = stickerChoices.length\n      ? '如果对方明确要表情包/斗图，先回一句不超过 20 字的话，再另起一行只写 [[表情:N]]；不要只发图不接话。'\n      : '';\n    const prompt = [userPrompt, stickerAskLine, stickerChoices.length ? fastStickerHintText(stickerChoices) : ''].filter(Boolean).join('\\n\\n');\n`
);

// 3) If the model still returns only a sticker token, keep a short text line so the reply is not swallowed.
replaceOnce(
  'sticker-only-fallback',
  /(    const parts = out\.split\(\/\\n\+\/\)\.map\(\(x\) => x\.trim\(\)\)\.filter\(Boolean\)\.slice\(0, 2\);\r?\n)/,
  `$1    if (!parts.length && fastStickerRef) parts.push('喏。');\n`
);

if (t === before) {
  console.error('NO_CHANGE');
  process.exit(3);
}
if (t.includes('直接发一张，不必进满血') || !t.includes('stickerAskLine') || !t.includes("parts.push('喏。')")) {
  console.error('VERIFY_FAILED');
  process.exit(4);
}

fs.copyFileSync(file, `${file}.bak_sticker_reply_${stamp}`);
fs.writeFileSync(file, t, 'utf8');
console.log('PATCHED ' + file);
console.log('backup ' + `${file}.bak_sticker_reply_${stamp}`);
