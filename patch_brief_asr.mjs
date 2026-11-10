// 给 brief.mjs 增加“没字幕就下载音频做语音识别”的兜底
import fs from 'node:fs';

const p = 'C:/qq-bridge/dsh-tools/bili-brief/brief.mjs';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const helper = `
async function transcribeAudio(bvid, cid, wbi) {
  const asrUrl = process.env.ASR_URL || 'http://127.0.0.1:19881/asr'
  try {
    const q = signWbi({ bvid, cid, fnval: 16, fourk: 1 }, wbi)
    const play = await getJson('https://api.bilibili.com/x/player/wbi/playurl?' + q)
    const dash = play?.data?.dash
    const audio = dash?.audio?.[0] || dash?.audio?.[1]
    const url = audio?.baseUrl || audio?.base_url || audio?.backupUrl?.[0]
    if (!url) return ''
    const ff = ffmpegBin()
    const tmpIn = path.join(os.tmpdir(), 'bili-asr-' + Date.now() + '.m4s')
    const tmpWav = path.join(os.tmpdir(), 'bili-asr-' + Date.now() + '.wav')
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(90000) })
    if (!res.ok) return ''
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 2048) return ''
    fs.writeFileSync(tmpIn, buf)
    // 最多转写 10 分钟，16k 单声道
    await pexec(ff, ['-y', '-loglevel', 'error', '-i', tmpIn, '-t', '600', '-ac', '1', '-ar', '16000', tmpWav], { timeout: 180000 })
    const wav = fs.readFileSync(tmpWav)
    try { fs.unlinkSync(tmpIn) } catch {}
    try { fs.unlinkSync(tmpWav) } catch {}
    const r = await fetch(asrUrl, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
      signal: AbortSignal.timeout(600000)
    })
    if (!r.ok) return ''
    const j = await r.json().catch(() => null)
    return String(j?.text || '').trim()
  } catch {
    return ''
  }
}
`;

if (!t.includes('async function transcribeAudio')) {
  t = t.replace('export async function buildBrief(', helper + '\nexport async function buildBrief(');
}

const oldCall = "  if (subtitleText) lines.push(`字幕节选：${trim(subtitleText, 2600)}`)";
const newCall = oldCall + `
  // 没有字幕的视频：下载音频做语音识别（本地 FunASR，经反向隧道）
  if (!subtitleText && cid) {
    const asr = await transcribeAudio(bvid, cid, wbi)
    if (asr) lines.push('语音识别：' + trim(asr, 1800))
    else lines.push('语音识别：失败或为空')
  }`;
if (t.includes(oldCall)) { t = t.replace(oldCall, newCall); console.log('call inserted'); } else console.log('MISS call anchor');

if (t !== before) {
  fs.writeFileSync(p + '.bak_asr', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('brief.mjs updated, len', t.length);
} else console.log('no change');
