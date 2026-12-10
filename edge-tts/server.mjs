// 羽毛笔 · 服务器端 TTS（Edge 神经语音，零安装、零依赖）
//
// 背景：羽毛笔原先靠本机 GPT-SoVITS（D:\GPT-SoVITS，22.8GB + GPU）提供嗓音，
// 桥接通过反向隧道 127.0.0.1:19880 拿音频。要让羽毛笔「独立在服务器上运行」，
// 服务器必须自己会说话。这里用 Edge 朗读接口（微软在线神经语音）实现，
// 不需要装任何 npm 包：Node 自带 tls/crypto/http，WebSocket 客户端在本文件里手写。
//
// 接口与本机 tts_server.py 对齐，桥接侧零改动：
//   GET  /health -> {"ok":true,...}
//   POST /tts    -> audio/mpeg（body: {"text":"…","speed":1.0}）
//   POST /sing   -> audio/mpeg（没有歌声模型，用同一嗓音把歌词念出来，避免 500/静默）
//
// 可调：FEATHER_TTS_PORT(9880) / FEATHER_TTS_VOICE(zh-CN-XiaoxiaoNeural)
//       FEATHER_TTS_RATE(+6%) / FEATHER_TTS_PITCH(+0Hz)
import http from 'node:http';
import tls from 'node:tls';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';
import fs from 'node:fs';

const PORT = Number(process.env.FEATHER_TTS_PORT || 9880);
const HOST = process.env.FEATHER_TTS_HOST || '127.0.0.1';
const VOICE = process.env.FEATHER_TTS_VOICE || 'zh-CN-XiaoxiaoNeural';
const RATE = process.env.FEATHER_TTS_RATE || '+6%';
const PITCH = process.env.FEATHER_TTS_PITCH || '+0Hz';
const MAX_CHARS = 1200;
let lastEngine = 'none';

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_VERSION = '130.0.2849.68';
const WS_HOST = 'speech.platform.bing.com';
const WS_PATH = '/consumer/speech/synthesize/readaloud/edge/v1';
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

const log = (...a) => console.log(`[tts] ${new Date().toISOString()}`, ...a);

// Sec-MS-GEC：接口要求的时钟签名。5 分钟一档的 Windows 文件时间戳 + 固定 token 的 SHA256。
function gecCandidates() {
  // 微软这段签名有两代写法，线上出现过切换：把两种都备着，403 就换下一个。
  let ticks = Math.floor(Date.now() / 1000) + 11644473600;
  ticks -= ticks % 300;
  const sha = (s) => crypto.createHash('sha256').update(s, 'ascii').digest('hex').toUpperCase();
  return [
    sha(`${ticks}${TRUSTED_CLIENT_TOKEN}`),            // 现行：秒级 Windows 时间戳 + token
    sha(`${TRUSTED_CLIENT_TOKEN}${ticks * 10_000_000}`) // 旧版：100ns 时间戳，token 在前
  ];
}

const escapeXml = (t) => String(t)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&apos;');

const ssml = (text) => `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>`
  + `<voice name='${VOICE}'><prosody pitch='${PITCH}' rate='${RATE}' volume='+0%'>`
  + `${escapeXml(text)}</prosody></voice></speak>`;

// ── 极简 WebSocket 客户端（RFC6455，客户端掩码、文本帧、二进制帧、分片、ping/pong）──
function wsConnect(pathWithQuery, extraHeaders, onMessage, onClose, timeoutMs) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    let settled = false;
    let buffer = Buffer.alloc(0);
    let handshakeDone = false;
    let fragments = [];
    let fragmentOpcode = 0;

    const socket = tls.connect({ host: WS_HOST, port: 443, servername: WS_HOST }, () => {
      const lines = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: ${WS_HOST}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
        '', ''
      ];
      socket.write(lines.join('\r\n'));
    });
    socket.setNoDelay(true);
    socket.setTimeout(timeoutMs);

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      reject(err);
    };
    socket.on('error', (e) => fail(e));
    socket.on('timeout', () => fail(new Error('ws timeout')));
    socket.on('close', () => { if (!settled) { settled = true; onClose?.(); } });

    const sendFrame = (opcode, payload) => {
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
      const mask = crypto.randomBytes(4);
      const len = data.length;
      let header;
      if (len < 126) {
        header = Buffer.alloc(2);
        header[1] = 0x80 | len;
      } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[1] = 0x80 | 126;
        header.writeUInt16BE(len, 2);
      } else {
        header = Buffer.alloc(10);
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      header[0] = 0x80 | opcode;
      const masked = Buffer.alloc(len);
      for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i & 3];
      socket.write(Buffer.concat([header, mask, masked]));
    };

    const handleFrame = (fin, opcode, payload) => {
      if (opcode === 0x8) { try { socket.end(); } catch {} return; }
      if (opcode === 0x9) { sendFrame(0xA, payload); return; }
      if (opcode === 0xA) return;
      if (opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments);
          fragments = [];
          onMessage(fragmentOpcode === 0x1 ? full.toString('utf8') : full);
        }
        return;
      }
      if (!fin) { fragmentOpcode = opcode; fragments = [payload]; return; }
      onMessage(opcode === 0x1 ? payload.toString('utf8') : payload);
    };

    const parse = () => {
      for (;;) {
        if (buffer.length < 2) return;
        const fin = (buffer[0] & 0x80) !== 0;
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let len = buffer[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          len = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        let maskKey = null;
        if (masked) {
          if (buffer.length < offset + 4) return;
          maskKey = buffer.subarray(offset, offset + 4);
          offset += 4;
        }
        if (buffer.length < offset + len) return;
        let payload = buffer.subarray(offset, offset + len);
        if (maskKey) {
          const out = Buffer.alloc(len);
          for (let i = 0; i < len; i += 1) out[i] = payload[i] ^ maskKey[i & 3];
          payload = out;
        }
        buffer = buffer.subarray(offset + len);
        handleFrame(fin, opcode, payload);
      }
    };

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshakeDone) {
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buffer.subarray(0, idx).toString('utf8');
        buffer = buffer.subarray(idx + 4);
        if (!/^HTTP\/1\.1 101/i.test(head)) {
          fail(new Error(`ws handshake failed: ${head.split('\r\n')[0]}`));
          return;
        }
        handshakeDone = true;
        settled = true;
        resolve({ sendText: (t) => sendFrame(0x1, t), close: () => { try { socket.end(); } catch {} } });
        parse();
        return;
      }
      parse();
    });
  });
}

// ── 合成：speech.config 声明输出格式 → ssml 帧 → 收 binary 帧里的 mp3 ──
async function synthesizeOnce(text, gec, timeoutMs = 45000) {
  const requestId = crypto.randomUUID().replaceAll('-', '');
  const connectionId = crypto.randomUUID().replaceAll('-', '');
  const url = `${WS_PATH}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${connectionId}`;
  const audio = [];
  let done;
  const finished = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`edge tts timeout ${timeoutMs}ms`)), timeoutMs);
    done = (err) => { clearTimeout(timer); err ? reject(err) : resolve(); };
  });
  // 防止 wsConnect 先失败时，45s 定时器稍后 reject 一个没人处理的 Promise（Node 22 会因此退出进程）
  finished.catch(() => {});

  const ws = await wsConnect(url, {
    'Pragma': 'no-cache',
    'Cache-Control': 'no-cache',
    'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_VERSION} Edg/${CHROMIUM_VERSION} Safari/537.36 Edg/${CHROMIUM_VERSION}`,
    'Sec-MS-GEC': gec,
    'Sec-MS-GEC-Version': `1-${CHROMIUM_VERSION}`
  }, (message) => {
    if (typeof message === 'string') {
      if (message.includes('Path:turn.end')) done(null);
      return;
    }
    if (message.length < 2) return;
    const headerLength = message.readUInt16BE(0);
    const header = message.subarray(2, 2 + headerLength).toString('utf8');
    if (!header.includes('Path:audio')) return;
    audio.push(message.subarray(2 + headerLength));
  }, () => done(new Error('edge tts socket closed')), timeoutMs);

  const stamp = new Date().toISOString();
  ws.sendText(
    `X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
    + `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"${OUTPUT_FORMAT}"}}}}`
  );
  ws.sendText(
    `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp}Z\r\nPath:ssml\r\n\r\n`
    + ssml(text)
  );

  try {
    await finished;
  } finally {
    ws.close();
  }
  if (!audio.length) throw new Error('edge tts returned no audio');
  return Buffer.concat(audio);
}

// 服务器本机兜底：Windows SAPI（中文 Huihui）+ 随桥接自带的 ffmpeg 转 mp3。
// Edge 在线接口在 2026-11 起对这类直连握手回 403（本地/服务器都一样），
// 所以线上真正出声的是这条兜底路径；换成别的神经 TTS 时只要让它先成功即可。
const FFMPEG = 'C:/Users/Administrator/ffmpeg/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe';

function synthesizeSapi(text, timeoutMs = 60000) {
  const tmpBase = `C:/qq-bridge/edge-tts/tmp-${process.pid}-${Date.now()}`;
  const txt = `${tmpBase}.txt`;
  const wav = `${tmpBase}.wav`;
  const mp3 = `${tmpBase}.mp3`;
  fs.writeFileSync(txt, text, 'utf8');
  const { spawnSync } = childProcess;
  const p1 = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', 'C:/qq-bridge/edge-tts/sapi.ps1',
    '-TextFile', txt, '-OutFile', wav
  ], { timeout: timeoutMs, windowsHide: true });
  if (p1.status !== 0) throw new Error('sapi failed: ' + (p1.stderr?.toString('utf8') || p1.status));
  log('sapi wav bytes=' + (fs.existsSync(wav) ? fs.statSync(wav).size : -1));
  const p2 = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', wav, '-codec:a', 'libmp3lame', '-q:a', '4', mp3], { timeout: timeoutMs, windowsHide: true });
  if (p2.status !== 0) throw new Error('ffmpeg failed: ' + (p2.stderr?.toString('utf8') || p2.status));
  log('ffmpeg mp3 bytes=' + (fs.existsSync(mp3) ? fs.statSync(mp3).size : -1));
  const audio = fs.readFileSync(mp3);
  for (const f of [txt, wav, mp3]) { try { fs.unlinkSync(f); } catch {} }
  return audio;
}
async function synthesize(text) {
  // FEATHER_TTS_EDGE=0：跳过在线 edge-tts（服务器出网被拦时握手会卡 45s），直接用本机 SAPI
  if (process.env.FEATHER_TTS_EDGE === '0') {
    log('edge disabled by FEATHER_TTS_EDGE=0, using sapi');
    lastEngine = 'sapi';
    return synthesizeSapi(text);
  }
  let lastError = null;
  for (const gec of gecCandidates()) {
    try {
      const audio = await synthesizeOnce(text, gec);
      lastEngine = 'edge';
      return audio;
    } catch (error) {
      lastError = error;
      if (!/403|handshake/i.test(String(error?.message || ''))) break;
    }
  }
  log(`edge unavailable (${lastError?.message || 'unknown'}), falling back to sapi`);
  lastEngine = 'sapi';
  return synthesizeSapi(text);
}
const sendJson = (res, code, obj) => {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length });
  res.end(body);
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, engine: 'edge-tts+sapi', lastEngine, voice: VOICE, rate: RATE, pitch: PITCH, port: PORT });
  }
  if (req.method === 'POST' && (url.pathname === '/tts' || url.pathname === '/sing')) {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'invalid json' }); }
      let text = String(payload.text ?? '').trim();
      if (!text) return sendJson(res, 400, { error: 'text required' });
      if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS);
      const started = Date.now();
      try {
        const audio = await synthesize(text);
        res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': audio.length });
        res.end(audio);
        log(`ok ${text.length} chars -> ${audio.length} bytes in ${Date.now() - started}ms (${url.pathname})`);
      } catch (error) {
        log(`fail: ${error?.message || error}`);
        sendJson(res, 502, { error: String(error?.message || error) });
      }
    });
    return;
  }
  return sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => log(`listening http://${HOST}:${PORT} voice=${VOICE} rate=${RATE}`));




