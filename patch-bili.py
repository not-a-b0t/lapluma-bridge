# -*- coding: utf-8 -*-
"""给 web_fetch 增加 B 站专用解析（含自动获取 buvid3 Cookie，规避机房 IP 的 412 风控）。"""
import shutil, os

SRC = r'C:\Users\User\qq-bridge\src\mcp-web-search-safe.js'
BAK = SRC + '.bak_bili'
# 从原始备份重来，保证可重复执行
if os.path.exists(BAK):
    shutil.copy(BAK, SRC)
src = open(SRC, encoding='utf-8').read()
orig_len = len(src)

anchor = "const server = new McpServer({ name: 'web-search-safe', version: '0.2.1-r1' });"
helpers = r"""/**
 * B 站（视频）专用解析。
 *
 * 为什么单独做：bilibili 视频页是重 JS 渲染的，抓 HTML 只能拿到 <title>，
 * 简介/UP主/时长/分P 都在 __INITIAL_STATE__ 里且常被体积截断。官方 view 接口
 * 直接给结构化 JSON。
 *
 * 注意：机房 IP（阿里云等）裸请求会被风控返回 412，必须先访问首页拿 buvid3
 * 之类的基础 Cookie 再请求，才稳定。所以这里带一个 6 小时的 Cookie 缓存。
 */
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const BILI_VIDEO_RE = /\/(?:video|s)\/(BV[0-9A-Za-z]{10}|av\d+)/i;
let biliCookie = { value: '', at: 0 };

function isBiliHost(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'b23.tv' || h === 'www.bilibili.com' || h === 'm.bilibili.com' || h === 'bilibili.com';
  } catch {
    return false;
  }
}

function biliVideoId(u) {
  const m = BILI_VIDEO_RE.exec(String(u ?? ''));
  return m ? m[1] : null;
}

async function getBiliCookie() {
  const now = Date.now();
  if (biliCookie.value && now - biliCookie.at < 6 * 3600 * 1000) return biliCookie.value;
  try {
    const res = await fetch('https://www.bilibili.com/', {
      headers: { 'user-agent': BILI_UA },
      signal: AbortSignal.timeout(12000),
    });
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    let cookie = list.map((c) => String(c).split(';')[0]).join('; ');
    if (!cookie) {
      const raw = res.headers.get('set-cookie');
      if (raw) cookie = String(raw).split(';')[0];
    }
    if (cookie) biliCookie = { value: cookie, at: now };
    return cookie;
  } catch {
    return biliCookie.value;
  }
}

function fmtCount(n) {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return '?';
  if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
  if (v >= 10000) return (v / 10000).toFixed(1) + '万';
  return String(v);
}

function fmtDur(s) {
  const v = Math.max(0, Math.round(Number(s ?? 0)));
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  const sec = v % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

async function resolveBiliId(rawUrl, cookie) {
  let id = biliVideoId(rawUrl);
  if (id) return { id, finalUrl: rawUrl };
  if (!isBiliHost(rawUrl)) return { id: null, finalUrl: rawUrl };
  try {
    const res = await fetch(rawUrl, {
      redirect: 'follow',
      headers: { 'user-agent': BILI_UA, ...(cookie ? { cookie } : {}) },
      signal: AbortSignal.timeout(12000),
    });
    const finalUrl = res.url || rawUrl;
    return { id: biliVideoId(finalUrl), finalUrl };
  } catch {
    return { id: null, finalUrl: rawUrl };
  }
}

async function fetchBiliVideo(rawUrl) {
  if (!isBiliHost(rawUrl)) return null;
  const cookie = await getBiliCookie();
  const { id, finalUrl } = await resolveBiliId(rawUrl, cookie);
  if (!id) return null;

  const q = /^av\d+$/i.test(id) ? `aid=${id.slice(2)}` : `bvid=${id}`;
  const api = `https://api.bilibili.com/x/web-interface/view?${q}`;
  let j = null;
  try {
    const res = await fetch(api, {
      headers: { 'user-agent': BILI_UA, referer: 'https://www.bilibili.com/', ...(cookie ? { cookie } : {}) },
      signal: AbortSignal.timeout(15000),
    });
    j = await res.json();
  } catch {
    return null;
  }
  if (!j || j.code !== 0 || !j.data) return null;

  const d = j.data;
  const lines = [];
  lines.push(`【B站视频】${d.title ?? '(无标题)'}`);
  lines.push(
    `UP主：${d.owner?.name ?? '未知'} | 时长：${fmtDur(d.duration)} | 播放：${fmtCount(d.stat?.view)} | 弹幕：${fmtCount(d.stat?.danmaku)} | 点赞：${fmtCount(d.stat?.like)}`
  );
  const meta = [`BV号：${d.bvid ?? id}`];
  if (d.pubdate) {
    try {
      meta.push(`发布于 ${new Date(d.pubdate * 1000).toLocaleDateString('zh-CN')}`);
    } catch {}
  }
  if (d.tname) meta.push(`分区：${d.tname}`);
  lines.push(meta.join(' | '));

  const pages = Array.isArray(d.pages) ? d.pages : [];
  if (pages.length > 1) {
    const list = pages.slice(0, 12).map((p, i) => `P${p.page ?? i + 1} ${p.part ?? ''}`.trim()).join(' / ');
    lines.push(`分P（共 ${pages.length}）：${list}${pages.length > 12 ? ' …' : ''}`);
  }

  const desc = String(d.desc ?? '').replace(/\s+/g, ' ').trim();
  if (desc && desc !== '-') lines.push(`简介：${desc.slice(0, 600)}`);

  lines.push(`链接：${finalUrl || rawUrl}`);
  lines.push('（以上为 B 站官方接口返回的结构化信息）');
  return lines.join('\n');
}

const server = new McpServer({ name: 'web-search-safe', version: '0.2.1-r1' });"""

if anchor not in src:
    print('ANCHOR1_MISS')
    raise SystemExit(2)
src = src.replace(anchor, helpers, 1)

old_call = """  async ({ url }) => {
    try {
      const result = await safeFetch(url);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {"""
new_call = """  async ({ url }) => {
    try {
      // B 站视频优先走官方接口（页面是重 JS 的，抓 HTML 拿不到简介/UP主/分P）
      const bili = await fetchBiliVideo(url).catch(() => null);
      if (bili) {
        return { content: [{ type: 'text', text: bili }] };
      }
      const result = await safeFetch(url);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {"""
if old_call not in src:
    print('ANCHOR2_MISS')
    raise SystemExit(3)
src = src.replace(old_call, new_call, 1)

old_desc = "'只读抓取 HTTP(S) 网页正文，返回纯文本/HTML 前 50000 字符。禁止访问内网/本机地址，不执行任何本地操作。',"
new_desc = ("'只读抓取 HTTP(S) 网页正文，返回纯文本/HTML 前 50000 字符。"
            "对 B 站视频链接（bilibili.com/video、b23.tv 短链）会自动改用官方接口返回标题/UP主/时长/播放量/分P/简介，"
            "比抓页面正文更完整——群友发 B 站链接时直接用它看内容。"
            "禁止访问内网/本机地址，不执行任何本地操作。',")
if old_desc not in src:
    print('ANCHOR3_MISS')
    raise SystemExit(4)
src = src.replace(old_desc, new_desc, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig_len, '->', len(src))
