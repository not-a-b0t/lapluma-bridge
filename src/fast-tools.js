// 快速通道的「直调工具」：画图 / 搜索 / 提醒 / B站总结。
//
// 这些操作原本都靠拉起完整 agent（读整段上下文 + 加载全部工具 schema）来完成，
// 但实际只需要一次模块调用。抽出来之后：
//   · bridge.js 少 250+ 行
//   · 每个工具可以单独改、单独测，不会牵动主流程
//
// 依赖全部由 bridge.js 注入（保持单向依赖：模块不 import bridge）。

export function createFastTools(deps) {
  const {
    getCfg,
    log,
    webSearch,
    renderSvgPng,
    sendLocalMediaV2,
    addReminder,
    buildBiliBriefBlock,
    fastProviderKeyV2,
    parseChatCompletion,
    getSocialV2State,
  } = deps;

  // 取「最后一条对方消息」的纯文本
  function incomingText(key) {
    try {
      const st = getSocialV2State(key);
      const last = (st.recentMessages || []).filter((m) => !m.isSelf && !m.biliBrief).slice(-1)[0];
      return String(last?.plain || last?.text || '').trim();
    } catch {
      return '';
    }
  }

  // 直接发一条文本（不经过 sendChain，一次性回复够用）
  async function replyText(key, content) {
    const cfg = getCfg();
    const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const [kind, id] = key.split(':');
    const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg';
    const segments = [{ type: 'text', data: { text: String(content).slice(0, 1800) } }];
    const params = kind === 'private' ? { user_id: Number(id), message: segments } : { group_id: Number(id), message: segments };
    await fetch(`${httpUrl}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.snowluma?.accessToken ? { authorization: `Bearer ${cfg.snowluma.accessToken}` } : {}),
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(20000),
    });
  }

  // 画图：快速通道模型写 SVG → 本地渲染 → 发图
  async function draw(key) {
    const cfg = getCfg();
    const text = incomingText(key);
    if (!text) return false;
    const apiKey = fastProviderKeyV2();
    if (!apiKey) return false;
    const model = String(cfg.socialV2?.fastReply?.model || 'deepseek-v4.1-flash');
    const base = String(cfg.socialV2?.fastReply?.baseUrl || 'https://88api.ai/v1').replace(/\/+$/, '');
    const sys = '你是插图机器人。根据描述生成一个简洁的 SVG 图（viewBox 0 0 900 900，构图完整、配色克制）。只输出 SVG 代码本身，不要解释，不要 markdown 代码块。';
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: text }],
        stream: false,
        max_tokens: 3000,
      }),
      signal: AbortSignal.timeout(90000),
    });
    const body = await parseChatCompletion(res);
    let svg = String(body?.choices?.[0]?.message?.content ?? '').trim();
    svg = svg.replace(/^```(?:svg|xml)?\s*/i, '').replace(/```\s*$/, '').trim();
    const start = svg.indexOf('<svg');
    if (start > 0) svg = svg.slice(start);
    if (!svg.startsWith('<svg')) {
      log(`[fast] ${key} 画图：模型没给出 SVG，回退`);
      return false;
    }
    const png = await renderSvgPng(svg, { width: 900, height: 900, label: 'draw' });
    if (!png || !png.length) return false;
    await sendLocalMediaV2(key, png, { kind: 'image', mime: 'image/png', caption: '', timeoutMs: 120000 });
    log(`[fast] ${key} 画图已直接生成并发送（${Math.round(png.length / 1024)} KB）`);
    return true;
  }

  // 搜索：web-search 取前 3 条
  async function search(key) {
    const text = incomingText(key);
    const query = text
      .replace(/^(?:你|能不能|可以|能|可不可以|帮我|给我|替我|帮忙|麻烦你)?\s*(?:搜|查|搜索|百度|谷歌)(?:一下|一搜|一?个)?\s*/u, '')
      .replace(/[。！？!?]+$/u, '')
      .trim();
    if (!query || query.length > 80) return false;
    const out = await webSearch(query, { maxResults: 5 });
    const results = Array.isArray(out?.results) ? out.results.slice(0, 3) : [];
    if (!results.length) {
      await replyText(key, `没搜到「${query}」的相关结果。`);
      return true;
    }
    const lines = results
      .map((r, i) => {
        const head = `${i + 1}. ${r.title || '(无标题)'}`;
        const link = r.url ? '\n' + r.url : '';
        const snip = r.snippet ? '\n' + String(r.snippet).slice(0, 70) : '';
        return head + link + snip;
      })
      .join('\n\n');
    await replyText(key, lines);
    log(`[fast] ${key} 搜索「${query}」直接回复 ${results.length} 条（${out?.provider || '?'}）`);
    return true;
  }

  // 提醒：解析「N 点 / N 分钟后 / 明天 N 点」→ addReminder
  async function remind(key) {
    const text = incomingText(key);
    const now = new Date();
    let at = 0;
    const inMin = /(\d{1,4})\s*分钟?后/.exec(text);
    const clock = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(text) || /(\d{1,2})\s*点(?:\s*(\d{1,2})\s*分?)?/.exec(text);
    if (inMin) {
      at = Date.now() + Number(inMin[1]) * 60 * 1000;
    } else if (clock) {
      const hh = Number(clock[1]);
      const mm = Number(clock[2] || 0);
      if (hh <= 23 && mm <= 59) {
        const target = new Date(now);
        target.setHours(hh, mm, 0, 0);
        if (/明天/.test(text) || target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
        at = target.getTime();
      }
    }
    if (!at) {
      await replyText(key, '要提醒什么？说个时间，比如「提醒我 8 点吃药」或「20 分钟后提醒我喝水」。');
      return true;
    }
    const content = text
      .replace(/提醒我|设(?:一?个)?提醒|定(?:一?个)?闹钟|叫我起|到点告诉我/gu, '')
      .replace(/^[，,。\s]+/u, '')
      .trim() || '提醒';
    addReminder({ key, at, text: content });
    const when = new Date(at);
    const p = (n) => String(n).padStart(2, '0');
    await replyText(key, `好，${p(when.getMonth() + 1)}-${p(when.getDate())} ${p(when.getHours())}:${p(when.getMinutes())} 提醒你：${content}`);
    log(`[fast] ${key} 提醒已设置 ${p(when.getMonth() + 1)}-${p(when.getDate())} ${p(when.getHours())}:${p(when.getMinutes())}：${content}`);
    return true;
  }

  // B 站链接：只在明确要求总结时跑，且只要一小段
  async function bili(key) {
    const st = getSocialV2State(key);
    const block = await buildBiliBriefBlock({ messages: st.recentMessages || [] });
    if (!block) return false;
    const short = String(block).replace(/\n{2,}/g, '\n').slice(0, 600);
    await replyText(key, short);
    log(`[fast] ${key} B 站链接直接总结（${short.length} 字）`);
    return true;
  }

  return { incomingText, replyText, draw, search, remind, bili };
}
