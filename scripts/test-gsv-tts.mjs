// GPT-SoVITS 语音合成自检（不需要真的装 GSV）：
// 1) 配置归一化 / 请求体构造 / 路径校验
// 2) 用一个本地假 GSV 服务验证 synthesizeSpeech 的完整链路（真实 HTTP + 真实 wav 字节）
// 3) 错误路径：字数超限、参考音频缺失、GSV 400、GSV 返回 JSON、接口没起来
//
// 为什么用假服务而不是真 GSV：合成依赖显卡与 10GB 级模型，CI/新机器上跑不了；
// 而插件真正会出错的地方（字段名、content-type、错误透传）都能在假服务上覆盖。
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  assertReady,
  buildTtsPayload,
  ensureServerReady,
  gsvStatus,
  isRemoteApi,
  parseApiUrl,
  probeServer,
  resolveGsvConfig,
  synthesizeSpeech,
  treatsPathsAsRemote
} from '../src/gsv-tts.js';

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.error(`  ❌ ${name}`); }
}

/** 生成一段 16kHz 单声道 16bit PCM 的正弦波 wav（足够骗过 RIFF 校验与 ffprobe）。 */
function makeWav({ seconds = 0.4, freq = 440, sampleRate = 16000 } = {}) {
  const samples = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 8000);
    data.writeInt16LE(v, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);            // PCM
  header.writeUInt16LE(1, 22);            // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gsv-tts-test-'));
const REF = path.join(TMP, 'ref.wav');
fs.writeFileSync(REF, makeWav({ seconds: 0.3 }));

console.log('## 配置归一化');
{
  const c = resolveGsvConfig({});
  ok(c.enabled === false, '默认关闭（没装 GSV 时不会静默失败）');
  ok(c.apiUrl === 'http://127.0.0.1:9880', '默认端口 9880（不带结尾斜杠）');
  const c2 = resolveGsvConfig({
    enabled: true,
    apiUrl: 'http://127.0.0.1:9880///',
    refLang: 'ZH',
    textLang: '火星文',
    maxChars: '30',
    speedFactor: 99
  });
  ok(c2.apiUrl === 'http://127.0.0.1:9880', '去掉地址结尾斜杠');
  ok(c2.refLang === 'zh', '语言代码小写化');
  ok(c2.textLang === 'auto', '非法 textLang 回退 auto');
  ok(c2.maxChars === 30, '数字型字符串转数字');
  ok(c2.speedFactor === 2, '语速夹到 [0.5, 2]');
  const p = parseApiUrl('http://127.0.0.1:9880');
  ok(p.host === '127.0.0.1' && p.port === 9880, 'parseApiUrl 拆出 host/port');
  let threw = false;
  try { parseApiUrl('ws://127.0.0.1:9880'); } catch { threw = true; }
  ok(threw, 'parseApiUrl 拒绝非 http(s) 协议');
}

console.log('## 请求体与前置校验');
{
  const cfg = resolveGsvConfig({ enabled: true, refAudioPath: REF, refText: '今天天气不错' });
  const payload = buildTtsPayload('你好呀', cfg);
  ok(payload.text === '你好呀', 'payload.text');
  ok(payload.ref_audio_path === path.resolve(REF), 'payload 用绝对路径（GSV 只认绝对路径）');
  ok(payload.prompt_text === '今天天气不错', 'payload.prompt_text 逐字传参考文本');
  ok(payload.prompt_lang === 'zh' && payload.text_lang === 'auto', 'payload 语言字段');
  ok(payload.media_type === 'wav' && payload.streaming_mode === false, 'payload 要 wav 非流式');

  let e = '';
  try { assertReady(resolveGsvConfig({ enabled: false })); } catch (err) { e = err.message; }
  ok(e.includes('未启用'), '未启用时给出明确错误');
  e = '';
  try { assertReady(resolveGsvConfig({ enabled: true, refAudioPath: path.join(TMP, 'nope.wav'), refText: 'x' })); } catch (err) { e = err.message; }
  ok(e.includes('参考音频文件不存在'), '参考音频不存在时给出路径');
  e = '';
  try { assertReady(resolveGsvConfig({ enabled: true, refAudioPath: REF, refText: '' })); } catch (err) { e = err.message; }
  ok(e.includes('参考文本'), '参考文本为空时提示');
  e = '';
  try { buildTtsPayload('   ', resolveGsvConfig({ enabled: true, refAudioPath: REF, refText: 'x' })); } catch (err) { e = err.message; }
  ok(e.includes('为空'), '空文本直接拒绝');
}

console.log('## 假 GSV 服务：正常合成');
const seen = { tts: [], gptWeights: 0, sovitsWeights: 0, auth: [] };
const fakeWav = makeWav({ seconds: 0.6, freq: 330 });
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/set_gpt_weights') { seen.gptWeights += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"message":"ok"}'); return; }
  if (url.pathname === '/set_sovits_weights') { seen.sovitsWeights += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"message":"ok"}'); return; }
  if (url.pathname === '/tts' && req.method === 'POST') {
    seen.auth.push(req.headers.authorization ?? null);
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch {}
      seen.tts.push(parsed);
      if (parsed.text === '触发500') { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"message":"boom"}'); return; }
      if (parsed.text === '触发JSON') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"message":"model not loaded"}'); return; }
      if (parsed.text === '触发空音频') { res.writeHead(200, { 'content-type': 'audio/wav' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(fakeWav);
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"message":"not found"}');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const apiUrl = `http://127.0.0.1:${port}`;

{
  const cfg = resolveGsvConfig({ enabled: true, apiUrl, refAudioPath: REF, refText: '测试台词' });
  ok(await probeServer({ host: '127.0.0.1', port }), 'probeServer 能发现监听中的端口');
  const r = await synthesizeSpeech({ text: '晚上好', cfg });
  ok(r.buffer.subarray(0, 4).toString('latin1') === 'RIFF', '拿到真实 wav 字节');
  ok(r.buffer.length === fakeWav.length && r.bytes === fakeWav.length, '字节数一致（没有截断/编码改写）');
  ok(seen.tts.at(-1)?.text === '晚上好' && seen.tts.at(-1)?.ref_audio_path === path.resolve(REF), '请求体确实发到了 /tts');
  ok(typeof r.elapsedMs === 'number' && r.elapsedMs >= 0, '返回耗时');

  // 权重只设置一次：第二次合成不应重复调用 /set_*
  const cfgW = resolveGsvConfig({ enabled: true, apiUrl, refAudioPath: REF, refText: '测试台词', gptWeights: REF, sovitsWeights: REF });
  await synthesizeSpeech({ text: '第一次', cfg: cfgW });
  await synthesizeSpeech({ text: '第二次', cfg: cfgW });
  ok(seen.gptWeights === 1 && seen.sovitsWeights === 1, '权重只切换一次（进程序缓存）');

  // 鉴权头：配了 apiKey 就必须带上，没配就别乱加
  await synthesizeSpeech({ text: '带钥匙', cfg: resolveGsvConfig({ enabled: true, apiUrl, apiKey: 'sk-fixture', refAudioPath: REF, refText: '测试台词' }) });
  ok(seen.auth.at(-1) === 'Bearer sk-fixture', 'apiKey 以 Authorization: Bearer 发出');
  ok(seen.auth[0] === null, '未配 apiKey 时不带鉴权头');
}

console.log('## 假 GSV 服务：错误路径');
{
  const base = { enabled: true, apiUrl, refAudioPath: REF, refText: '测试台词' };
  const cfg = resolveGsvConfig(base);
  let e = '';
  try { await synthesizeSpeech({ text: '触发500', cfg }); } catch (err) { e = err.message; }
  ok(e.includes('HTTP 500') && e.includes('boom'), 'HTTP 500 透出 GSV 的 message');
  e = '';
  try { await synthesizeSpeech({ text: '触发JSON', cfg }); } catch (err) { e = err.message; }
  ok(e.includes('model not loaded'), '200+JSON 也当失败（不是音频）');
  e = '';
  try { await synthesizeSpeech({ text: '触发空音频', cfg }); } catch (err) { e = err.message; }
  ok(e.includes('空音频'), '空响应体给可读错误');
  e = '';
  try { await synthesizeSpeech({ text: '一'.repeat(61), cfg }); } catch (err) { e = err.message; }
  ok(e.includes('超过上限'), '超字数在发请求前就被拦下');
  ok(seen.tts.every((t) => t.text !== '一'.repeat(61)), '超字数确实没打到 GSV');
}

console.log('## 接口没起来');
{
  const dead = `http://127.0.0.1:1`;
  ok(!(await probeServer({ host: '127.0.0.1', port: 1, timeoutMs: 300 })), 'probeServer 对关闭端口返回 false');
  let e = '';
  try {
    await ensureServerReady({ cfg: resolveGsvConfig({ enabled: true, apiUrl: dead, autoStart: false }) });
  } catch (err) { e = err.message; }
  ok(e.includes('没在运行') && e.includes('自动启动'), 'autoStart 关闭时给出可操作提示');

  e = '';
  try {
    await ensureServerReady({ cfg: resolveGsvConfig({ enabled: true, apiUrl: dead, autoStart: true }) });
  } catch (err) { e = err.message; }
  ok(e.includes('缺配置') && e.includes('pythonPath'), '自动启动缺路径时列出缺哪几项');

  const st = await gsvStatus({ cfg: resolveGsvConfig({ enabled: true, apiUrl: dead, refAudioPath: REF, refText: 'x' }) });
  ok(st.ready === false && st.problems.some((p) => p.includes('没在运行')), 'status 汇总问题而不是抛错');
}

console.log('## 远程部署（GSV 在另一台机器）');
{
  ok(isRemoteApi('http://127.0.0.1:9880') === false, '本机回环不算远程');
  ok(isRemoteApi('http://localhost:9880') === false, 'localhost 不算远程');
  ok(isRemoteApi('http://192.168.1.20:9880') === true, '内网 IP 算远程');
  ok(isRemoteApi('https://gsv.example.com/tts') === true, '域名算远程');

  // 参考音频在远端那台机器上：本机不 stat，也不改路径分隔符。
  const remoteCfg = resolveGsvConfig({
    enabled: true,
    apiUrl: 'http://192.168.1.20:9880',
    refAudioPath: '/data/voice/ref.wav',
    refText: '远端的参考台词'
  });
  let threw = '';
  try { assertReady(remoteCfg); } catch (err) { threw = err.message; }
  ok(threw === '', '远程模式不校验本机参考音频是否存在');
  const p = buildTtsPayload('你好', remoteCfg);
  ok(p.ref_audio_path === '/data/voice/ref.wav', '远程路径原样透传（不被 path.resolve 改成本机路径）');

  const noKey = resolveGsvConfig({ enabled: true, apiUrl: 'http://192.168.1.20:9880', refAudioPath: '/data/voice/ref.wav', refText: 'x' });
  ok(noKey.apiKey === '', 'apiKey 默认空');
  const withKey = resolveGsvConfig({ enabled: true, apiUrl: 'https://gsv.example.com', apiKey: 'sk-test', refAudioPath: '/data/ref.wav', refText: 'x' });
  ok(withKey.apiKey === 'sk-test', 'apiKey 保留');

  const st = await gsvStatus({ cfg: resolveGsvConfig({ enabled: true, apiUrl: 'http://192.0.2.1:9880', refAudioPath: '/data/ref.wav', refText: 'x' }) });
  ok(st.remote === true && st.ready === false, 'status 标出 remote 且未就绪');
  ok(st.problems.some((x) => x.includes('远端')), '远程不可达时给远端专属提示');

  threw = '';
  try {
    await ensureServerReady({ cfg: resolveGsvConfig({ enabled: true, apiUrl: 'http://192.0.2.1:9880', autoStart: true }) });
  } catch (err) { threw = err.message; }
  ok(threw.includes('远端') && !threw.includes('pythonPath'), '远程不会尝试本机拉起 python（错误里不要求 pythonPath）');

  // 端口转发场景：映射到 127.0.0.1，但文件在对面板 —— 必须能靠 remote 显式开关纠正
  const frpCfg = resolveGsvConfig({
    enabled: true, apiUrl: 'http://127.0.0.1:9880', remote: true,
    refAudioPath: '/data/voice/ref.wav', refText: '台词'
  });
  ok(treatsPathsAsRemote(frpCfg) === true, 'remote:true 覆盖自动判断（frp 映射到本机端口）');
  threw = '';
  try { assertReady(frpCfg); } catch (err) { threw = err.message; }
  ok(threw === '', 'remote:true 时不去本机找参考音频');
  const localCfg = resolveGsvConfig({ enabled: true, apiUrl: 'http://192.0.2.1:9880', remote: false, refAudioPath: REF, refText: 'x' });
  ok(treatsPathsAsRemote(localCfg) === false, 'remote:false 强制按本地路径处理');
}

server.close();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '✅ 全部通过' : '❌ 有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
