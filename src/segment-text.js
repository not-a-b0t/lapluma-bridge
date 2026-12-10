// 一处定义消息段显示文本，不请求网络；引用和昵称的 IO 由调用者注入。
import { forwardIdFromData } from './forward.js';

// QQ 卡片消息里的真实链接：json 卡片看 meta.detail_1.qqdocurl / jumpUrl，
// xml 卡片看 url="…" 属性。B 站分享基本都走前者，链接常被 URL 编码或带转义斜杠。
function cardUrlFromSegment(type, raw) {
  const s = String(raw ?? '')
  if (!s) return ''
  const clean = (u) => {
    if (typeof u !== 'string') return ''
    let v = u.replace(/\\\//g, '/').replace(/&amp;/g, '&').trim()
    if (/%3a%2f%2f/i.test(v)) { try { v = decodeURIComponent(v) } catch {} }
    if (!/^https?:\/\//i.test(v)) return ''
    // B 站短链后面常跟一大串分享参数（share_medium / bbid / ts …）。
    // 模型看到的就是「一串字母」，既没用又占上下文；短链只保留 ID 就够解析。
    try {
      const parsed = new URL(v)
      if (/(^|\.)b23\.tv$|bili2233\.cn$/i.test(parsed.hostname)) return `${parsed.origin}${parsed.pathname}`
    } catch {}
    return v
  }
  if (type === 'json') {
    try {
      const j = JSON.parse(s)
      const meta = j?.meta && typeof j.meta === 'object' ? j.meta : {}
      const detail = meta.detail_1 || meta.detail || meta.news || meta.notify || {}
      const candidates = [
        detail.qqdocurl, detail.jumpUrl, detail.url, detail?.button?.url,
        j?.jumpUrl, j?.url, j?.qqdocurl,
      ]
      for (const c of candidates) {
        const u = clean(c)
        if (u) return u
      }
    } catch { /* 不是合法 JSON：退回到下面的通用正则 */ }
  }
  // 兜底：有的卡片（QQ「网页分享」）不按约定放在 qqdocurl/jumpUrl 里，
  // 而是把链接塞在 desc/preview 等任意字段。先把 JSON 里的转义斜杠还原，
  // 再整段找第一个 http(s) 链接。没有还原的话 `https:\/\/…` 永远匹配不到。
  const unescaped = s.replace(/\\+\//g, '/')
  const m = /url\s*=\s*"(https?:[^"\\]+)"/i.exec(unescaped) || /(https?:\/\/[^\s"'<>\\\]\[,}]+)/.exec(unescaped)
  return m ? clean(m[1]) : ''
}

export async function segmentsToText(segments, options = {}) {
  const { resolveAtName, resolveReply, includeReply = true, skipAt = false } = options ?? {};
  // 有些 OneBot 实现直接把纯文本消息放在 message 字段里（string）
  if (typeof segments === 'string') return segments.trim();
  const out = [];
  for (const seg of segments ?? []) {
    const d = seg?.data ?? {};
    switch (seg?.type) {
      case 'text': out.push(d.text ?? ''); break;
      case 'at': {
        // skipAt：只要自己打的字（给唤醒判定用），@ 对象的昵称不算「提到了谁」
        if (skipAt) break;
        if (d.qq === 'all') {
          out.push('@全体成员');
        } else {
          // 优先把 @ 对象解析成群名片/昵称，解析不到再回退成 QQ 号。
          // 2026-11-28：昵称加方括号，否则模型会把「@某人」当成正文里的一句话念出来。
          let name = null;
          try { name = resolveAtName ? await resolveAtName(String(d.qq)) : null; } catch { name = null; }
          out.push(name ? `@[${name}]` : `@[${d.qq}]`);
        }
        break;
      }
      case 'face': out.push(`[表情${d.id ?? ''}]`); break;
      // 市场表情（mface）在部分网关实现里出现：有 summary 就用它，别让模型只看到 "[mface]"。
      case 'mface': out.push(`[表情${d.summary ? `:${d.summary}` : ''}]`); break;
      case 'image': out.push('[图片]'); break;
      case 'record': out.push('[语音]'); break;
      case 'video': out.push('[视频]'); break;
      case 'file': out.push(`[文件${d.name ?? ''}]`); break;
      case 'reply': {
        // 引用/回复段：默认解析成「被引用人 + 原文」，让 AI 能判断这句话是对谁说的；
        // includeReply=false 时跳过该段，得到“当前消息自己的文字”（用于指令/指向性判断）。
        if (!includeReply) break;
        let replyText = '';
        if (resolveReply) {
          try {
            const info = await resolveReply(String(d.id));
            if (info?.sender || info?.text) {
              const parts = [];
              if (info.sender) parts.push(info.sender);
              if (info.text) parts.push(info.text);
              replyText = `[引用 ${parts.join('：')}]`;
            }
          } catch {}
        }
        out.push(replyText || '[引用消息]');
        break;
      }
      case 'json':
      case 'xml': {
        // QQ 小程序卡片（B 站分享常见）真正的链接藏在 meta.detail_1.qqdocurl / jumpUrl 里，
        // xml 卡片则在 url="…" 属性上。原来一律输出「[卡片消息]」，模型手里没有任何链接，
        // 只能回「点开是空的」。这里把链接抠出来一并给它，后续 bili-brief 才能预取画面。
        const url = cardUrlFromSegment(seg?.type, d?.data ?? d?.content ?? d);
        // 只有 B 站链接是我们真能打开的（有 bili-brief）。别的卡片给了 URL 她也会一直
        // 尝试、然后反复说「打不开」——干脆不递链接，只标明类型（2026-11-13 反馈）。
        if (url && /b23\.tv|bili2233\.cn|bilibili\.com/i.test(url)) out.push(`[卡片消息 ${url}]`);
        else if (url) out.push('[卡片消息·外部链接]');
        else out.push('[卡片消息·无链接]');
        break;
      }
      // markdown：SnowLuma 1.14.9 的线上段落是 `{type:'markdown',data:{content}}`。
      // 上游 1.14.17+（commit 1934e4e7「include text alongside received markdown」）
      // 起还会带上 `data.text`。两个形状都读，这样将来升级 SnowLuma 运行时不会退化成
      // 字面量 `[markdown]` 被喂给模型。SDK 的 KnownMessageSegment 联合里没有 markdown，
      // 所以段类型是运行时多出来的 —— 这正是 default 分支原来会命中的情况。
      case 'markdown': out.push(String(d.text ?? d.content ?? '[Markdown]')); break;
      case 'forward': {
        const fid = forwardIdFromData(d);
        out.push(fid ? `[转发消息 id=${fid}]` : '[转发消息]');
        break;
      }
      default: out.push(`[${seg?.type ?? '未知'}]`); break;
    }
  }
  return out.join('').trim();
}

