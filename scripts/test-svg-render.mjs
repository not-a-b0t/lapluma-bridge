// SVG 画图 / 做视频（qq_svg）回归：
//   · 纯函数：SVG 校验（脚本/外部资源/XML 炸弹必须拒绝）、尺寸解析、上限
//   · 真渲染：PNG 签名/尺寸、MP4 生成（没有 ffmpeg 时明确跳过视频段）
//   · 桥接路由：白名单/agent token/工具开关/静默/参数校验；图片与视频段真的进了
//     OneBot 请求，且会话状态里记下了这次发送（AI 下轮能记起自己发过什么）。
//
// 全部离线：用 audit-bridge-harness 的临时 config/state 与记录型 fetch，
// 不连真实 QQ / DSH，也不会把任何东西发出去。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { bridgeHarness } from './audit-bridge-harness.mjs';
import {
  SVG_LIMITS,
  inspectSvg,
  renderSvgPng,
  renderSvgVideo,
  svgRendererAvailable,
  validateSvgSource,
} from '../src/svg-render.js';
import { resolveFfmpeg } from '../src/voice-core.js';

const CONSOLE = { 'x-console-token': 'fixture-console-token' };
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#0b1020"/><stop offset="1" stop-color="#4c1d95"/>
  </linearGradient></defs>
  <rect width="1000" height="1000" fill="url(#g)"/>
  <circle cx="500" cy="430" r="210" fill="#5eead4"/>
  <text x="500" y="820" text-anchor="middle" font-size="88"
        font-family="Microsoft YaHei, sans-serif" fill="#fff">画张图 羽毛笔</text>
</svg>`;

let failures = 0;
let skipped = 0;
async function test(name, run) {
  try { await run(); console.log('PASS', name); }
  catch (error) { failures++; console.error('FAIL', name, '—', error?.stack ?? error); }
}
function skip(name, reason) {
  skipped++;
  console.log('SKIP', name, '—', reason);
}

function ffmpegAvailable() {
  try {
    const binary = resolveFfmpeg({ ffmpegPath: process.env.FFMPEG_PATH || null });
    const result = spawnSync(binary, ['-version'], { stdio: 'ignore', timeout: 15000 });
    return result.status === 0;
  } catch {
    return false;
  }
}

function call(port, pathname, { method = 'GET', headers = {}, body, token } = {}) {
  const h = { 'content-type': 'application/json', ...CONSOLE, ...headers };
  if (token) h['x-agent-token'] = token;
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: h }, (response) => {
      let data = '';
      response.on('data', (chunk) => { data += chunk; });
      response.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: response.statusCode, json, body: data });
      });
    });
    request.on('error', reject);
    request.setTimeout(120000, () => request.destroy(new Error('request hung')));
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function withServer(h, run) {
  const server = h.startConsoleServer();
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  try { await run(server.address().port); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

const FONT_LOADED = await svgRendererAvailable();
if (!FONT_LOADED) {
  failures++;
  console.error('FAIL SVG 渲染器不可用：@resvg/resvg-js 未安装。请先在 qq-bridge 目录 npm install。');
}
const HAS_FFMPEG = ffmpegAvailable();

// ── 纯函数：校验 / 尺寸 ─────────────────────────────────────────────────────
await test('拒绝 <script> / <foreignObject> / DOCTYPE / 实体 / 事件属性', async () => {
  for (const bad of [
    '<svg><script>alert(1)</script></svg>',
    '<svg><foreignObject/></svg>',
    '<!DOCTYPE svg><svg/>',
    '<!ENTITY x "y"><svg/>',
    '<svg onload="alert(1)"></svg>',
  ]) {
    assert.throws(() => validateSvgSource(bad), /不允许|完整 SVG/, bad);
  }
});
await test('拒绝外部图片 / 字体 / 文件引用，但放行渐变与 data 图片', async () => {
  for (const bad of [
    '<svg><image href="https://example.com/a.png"/></svg>',
    '<svg><image xlink:href="//example.com/a.png"/></svg>',
    '<svg><image href="file:///C:/secret.png"/></svg>',
    '<svg><use href="../x.svg#a"/></svg>',
    '<svg><style>@import url(https://x/y.css);</style></svg>',
    '<svg><rect style="fill:url(https://x/y)"/></svg>',
    // resvg 会真的按本机绝对路径加载图片（实测 path 引用与 data URI 输出一致），必须拒绝。
    '<svg><image href="C:/Windows/secret.png"/></svg>',
    '<svg><image xlink:href="C:\\\\Windows\\\\secret.png"/></svg>',
    '<svg><image href="\\\\\\\\server\\\\share\\\\a.png"/></svg>',
    '<svg><rect style="fill:url(C:/secret.png)"/></svg>',
    '<svg><style>@font-face{src:url(C:/Windows/Fonts/secret.ttf)}</style></svg>',
    '<svg><image href="javascript:alert(1)"/></svg>',
    '<svg><image href="data:image/svg+xml;base64,AAAA"/></svg>',
  ]) {
    assert.throws(() => validateSvgSource(bad), /外部/, bad);
  }
  assert.doesNotThrow(() => validateSvgSource('<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/></svg>'));
  assert.doesNotThrow(() => validateSvgSource('<svg><use href="#a"/><rect fill="url(\'#g\')"/></svg>'));
  assert.doesNotThrow(() => validateSvgSource('<svg><image href="data:image/png;base64,AAAA"/></svg>'));
});
await test('超长 SVG 被拒绝（不会把进程内存打满）', async () => {
  const huge = `<svg>${'<rect/>'.repeat(Math.ceil(SVG_LIMITS.maxSourceChars / 6) + 10)}</svg>`;
  assert.throws(() => validateSvgSource(huge), /太大/);
});
await test('从 viewBox / width 解析固有尺寸', async () => {
  assert.deepEqual(inspectSvg('<svg viewBox="0 0 1000 720"></svg>').intrinsic, { width: 1000, height: 720 });
  assert.deepEqual(inspectSvg('<svg width="640" height="480"></svg>').intrinsic, { width: 640, height: 480 });
  assert.deepEqual(inspectSvg('<svg width="100%" height="100%"></svg>').intrinsic, { width: 1000, height: 1000 });
});

// ── 真渲染 ────────────────────────────────────────────────────────────────
await test('渲染 PNG：合法 PNG 签名 + 比例正确 + 不超过像素上限', async () => {
  if (!FONT_LOADED) throw new Error('缺少 @resvg/resvg-js');
  const image = await renderSvgPng(SVG, { width: 900, height: 900, background: '#05080f' });
  assert.equal(image.png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(image.width > 0 && image.height > 0);
  assert.ok(image.width * image.height <= SVG_LIMITS.maxPixels);
  assert.ok(image.png.length > 1000, '图片内容不应为空');
});
await test('渲染视频（单张 + 运镜）：真 MP4、有时长、有体积上限', async () => {
  if (!FONT_LOADED) throw new Error('缺少 @resvg/resvg-js');
  if (!HAS_FFMPEG) return skip('渲染视频（单张 + 运镜）', '当前环境没有 ffmpeg');
  const video = await renderSvgVideo({ svg: SVG, motion: 'zoom-in', seconds: 2, fps: 24, width: 720, height: 720 });
  try {
    assert.equal(video.seconds, 2);
    assert.equal(video.width % 2, 0);
    assert.equal(video.height % 2, 0);
    assert.ok(video.bytes > 1000);
    assert.ok(video.bytes <= SVG_LIMITS.maxVideoBytes);
    const probe = spawnSync(resolveFfmpeg(), ['-i', video.path, '-hide_banner'], { encoding: 'utf8' });
    const text = String(probe.stderr || '');
    assert.match(text, /Video: h264/, '必须是 H.264 视频');
    assert.match(text, /720x720/, '尺寸应为请求的 720x720');
    assert.match(text, /Duration: 00:00:02/, '时长应为 2 秒');
  } finally { video.cleanup(); }
});
await test('渲染视频（多帧）：帧数组按 seconds 均匀播放', async () => {
  if (!FONT_LOADED) throw new Error('缺少 @resvg/resvg-js');
  if (!HAS_FFMPEG) return skip('渲染视频（多帧）', '当前环境没有 ffmpeg');
  const frames = [0, 1, 2].map((i) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="#111"/><circle cx="${260 + i * 240}" cy="500" r="120" fill="#f472b6"/></svg>`);
  const video = await renderSvgVideo({ frames, seconds: 2, width: 720, height: 720 });
  try {
    assert.equal(video.frames, 3);
    assert.equal(video.seconds, 2);
    assert.ok(video.bytes > 1000);
  } finally { video.cleanup(); }
});
await test('视频参数校验：一帧/未知运镜/非法时长会给出可读错误', async () => {
  if (!HAS_FFMPEG) return skip('视频参数校验', '当前环境没有 ffmpeg');
  await assert.rejects(renderSvgVideo({ frames: [SVG], seconds: 2 }), /至少 2 帧/);
  await assert.rejects(renderSvgVideo({ svg: SVG, motion: 'warp', seconds: 2 }), /不支持的运镜/);
  await assert.rejects(renderSvgVideo({}), /需要 svg/);
});

// ── 桥接路由 ──────────────────────────────────────────────────────────────
async function makeHarness(config = {}) {
  return bridgeHarness({
    config: { socialV2: { enabled: true, tools: { sendSvg: true }, ...config } },
  });
}

await test('路由：图片渲染并作为 image 段发送，状态里记下 [图片:SVG]', async () => {
  const h = await makeHarness();
  try {
    h.setMode('reserved2');
    const st = h.getSocialV2State('group:456');
    await withServer(h, async (port) => {
      const res = await call(port, '/api/socialV2/svg', {
        method: 'POST', token: st.agentToken,
        body: { key: 'group:456', kind: 'image', svg: SVG, caption: '给你画的' },
      });
      assert.equal(res.status, 200, res.body);
      assert.equal(res.json?.ok, true);
      assert.equal(res.json?.kind, 'image');
      const send = h.calls.http.filter((c) => String(c.url).endsWith('/send_group_msg')).at(-1);
      assert.ok(send, '应当调用 OneBot send_group_msg');
      const segments = send.body?.message ?? [];
      assert.equal(segments[0]?.type, 'image');
      assert.match(String(segments[0]?.data?.file ?? ''), /^base64:\/\//);
      assert.equal(segments[1]?.type, 'text');
      assert.equal(segments[1]?.data?.text, '给你画的');
      assert.ok(h.getSocialV2State('group:456').recentMessages.some((m) => m.isSelf && /\[图片:SVG\]/.test(m.text)));
    });
  } finally { await h.close(); }
});
await test('路由：视频作为独立 video 段发送，不混文字；状态记下时长/运镜', async () => {
  if (!HAS_FFMPEG) return skip('路由：视频发送', '当前环境没有 ffmpeg');
  const h = await makeHarness();
  try {
    h.setMode('reserved2');
    const st = h.getSocialV2State('private:123');
    await withServer(h, async (port) => {
      const res = await call(port, '/api/socialV2/svg', {
        method: 'POST', token: st.agentToken,
        body: { key: 'private:123', kind: 'video', svg: SVG, motion: 'pulse', seconds: 1 },
      });
      assert.equal(res.status, 200, res.body);
      assert.equal(res.json?.ok, true);
      assert.equal(res.json?.kind, 'video');
      assert.equal(res.json?.seconds, 1);
      const send = h.calls.http.filter((c) => String(c.url).endsWith('/send_private_msg')).at(-1);
      assert.ok(send, '应当调用 OneBot send_private_msg');
      const segments = send.body?.message ?? [];
      assert.equal(segments.length, 1, '视频必须是独立消息（不能带文字段）');
      assert.equal(segments[0]?.type, 'video');
      assert.match(String(segments[0]?.data?.file ?? ''), /^base64:\/\//);
      assert.ok(h.getSocialV2State('private:123').recentMessages.some((m) => m.isSelf && /\[视频:SVG/.test(m.text)));
    });
  } finally { await h.close(); }
});
await test('路由：SVG 里的脚本/外部引用被拒绝，且一条都没发出去', async () => {
  const h = await makeHarness();
  try {
    h.setMode('reserved2');
    const st = h.getSocialV2State('group:456');
    const before = h.calls.http.length;
    await withServer(h, async (port) => {
      const res = await call(port, '/api/socialV2/svg', {
        method: 'POST', token: st.agentToken,
        body: { key: 'group:456', kind: 'image', svg: '<svg><script>alert(1)</script></svg>' },
      });
      assert.equal(res.status, 500);
      assert.match(String(res.json?.error ?? ''), /不允许/);
    });
    assert.equal(h.calls.http.length, before, '渲染失败不得触发任何发送');
  } finally { await h.close(); }
});
await test('路由：非白名单会话 / 关闭工具 / 静默模式 / 非法运镜全部拒绝', async () => {
  {
    const h = await makeHarness();
    try {
      h.setMode('reserved2');
      const st = h.getSocialV2State('group:456');
      await withServer(h, async (port) => {
        const denied = await call(port, '/api/socialV2/svg', {
          method: 'POST', token: st.agentToken, body: { key: 'group:999', kind: 'image', svg: SVG },
        });
        assert.equal(denied.status, 403, denied.body);
      });
    } finally { await h.close(); }
  }
  {
    const h = await makeHarness({ tools: { sendSvg: false } });
    try {
      h.setMode('reserved2');
      const st = h.getSocialV2State('group:456');
      await withServer(h, async (port) => {
        const disabled = await call(port, '/api/socialV2/svg', {
          method: 'POST', token: st.agentToken, body: { key: 'group:456', kind: 'image', svg: SVG },
        });
        assert.equal(disabled.status, 403, disabled.body);
        assert.match(String(disabled.json?.error ?? ''), /工具未启用/);
      });
    } finally { await h.close(); }
  }
  {
    const h = await makeHarness();
    try {
      h.setMode('reserved2');
      const st = h.getSocialV2State('group:456');
      await withServer(h, async (port) => {
        const badMotion = await call(port, '/api/socialV2/svg', {
          method: 'POST', token: st.agentToken, body: { key: 'group:456', kind: 'video', svg: SVG, motion: 'warp' },
        });
        assert.equal(badMotion.status, 400, badMotion.body);
        assert.match(String(badMotion.json?.error ?? ''), /motion/);
      });
    } finally { await h.close(); }
  }
  {
    const h = await makeHarness();
    try {
      h.setMode('reserved2');
      const st = h.getSocialV2State('group:456');
      // 静默由 state/current-role.json 驱动（桥接的临时 root 在 h.temp 下）。
      fs.writeFileSync(path.join(h.temp, 'state', 'current-role.json'), JSON.stringify({ role: '', mode: 'silent' }));
      await withServer(h, async (port) => {
        const silent = await call(port, '/api/socialV2/svg', {
          method: 'POST', token: st.agentToken, body: { key: 'group:456', kind: 'image', svg: SVG },
        });
        assert.equal(silent.status, 403, silent.body);
        assert.match(String(silent.json?.error ?? ''), /静默/);
      });
    } finally { await h.close(); }
  }
});

console.log(`\nSVG 渲染回归：${failures === 0 ? '全部通过' : `${failures} 项失败`}${skipped ? `（${skipped} 项因环境缺 ffmpeg 跳过）` : ''}`);
process.exitCode = failures ? 1 : 0;
