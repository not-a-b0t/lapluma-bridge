// Display-only sender formatting. Keep the original sender stored unchanged for routing,
// memory ownership and audit; this helper only makes a human label safe to embed in prompts.
export function displaySenderV2(name) {
  let label = String(name ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/gu, '').replace(/[\r\n\t]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!label) return '群友';
  const hasColon = /[：:]/u.test(label);
  const chars = [...label];
  if (chars.length > 12) label = chars.slice(0, 10).join('') + '…';
  return hasColon ? '（' + label + '）' : label;
}

// Only rewrite OneBot's rendered @[nickname] display token in a prompt string.
// The stored raw/plain message and parsed at-target IDs remain untouched.
export function displayAtV2(text) {
  return String(text ?? '').replace(/(^|\s)@([^\s@：:，,。！？!?]{1,80})/gu, (match, prefix, name) => {
    // segmentsToText emits a plain @name token (not @[name]); only rewrite tokens at a
    // whitespace boundary so URLs/email-like text are left alone. The leading @ stays,
    // preserving the fact that this rendered message addressed a QQ member.
    if (/^[a-z0-9._-]+$/i.test(name) && /(?:https?:|\w)@/i.test(prefix + match)) return match;
    return prefix + '@' + displaySenderV2(name);
  });
}

// 构建快速通道的历史窗口和显示文本。消息对象保留引用，调用层仍负责确定本轮目标。
export function projectFastHistoryV2(st, selfNameV2, clock = Date, targetSeq = 0) {
  // 先按 90 分钟时间窗过滤再取最后 12 条，并且每条带上相对时间。
  // 只按条数截会让 12 条横跨几个小时，模型分不清哪句是刚说的（2026-11-16 修）。
  const HISTORY_WINDOW_MS = 90 * 60 * 1000;
  const nowMs = clock.now();
  const inWindow = (st.recentMessages || []).filter((m) => !m.biliBrief && (nowMs - Number(m.time || nowMs)) < HISTORY_WINDOW_MS);
  // 纯占位行（[图片]/[表情]/[拍一拍]/[有人拍你]/[他们在闹]/[语音]）会挤掉真正的话题信息，过滤掉（2026-11-17）
  const isPlaceholderMsg = (m) => {
    const raw = String(m?.plain || m?.text || '').trim();
    if (!raw) return true;
    // Sticker annotations carry semantic labels used when the user asks for a matching sticker.
    // Preserve every non-empty [表情包:...] annotation, including nested labels such as [举牌].
    if (/\[表情包\s*:[\s\S]*\]/u.test(raw)) return false;
    // Remove known transport placeholders, then remove balanced/nested bracket groups repeatedly.
    // Repetition avoids leaving a stray closing bracket from nested placeholders.
    let visible = raw.replace(/\[(?:图片|表情|动画表情|商城表情|视频|语音(?:[^\]]*)?|拍一拍|有人拍你|他们在闹|卡片消息)[^\]]*\]/gu, ' ');
    for (let i = 0; i < 4; i += 1) {
      const next = visible.replace(/\[[^\[\]\r\n]{0,80}\]/gu, ' ');
      if (next === visible) break;
      visible = next;
    }
    return visible.replace(/[\[\]\s\u200B-\u200F\uFEFF]/gu, '').trim().length === 0;
  };
  const textOnly = inWindow.filter((m) => !isPlaceholderMsg(m));
  // Keep the anti-repetition filter indexes tied to one immutable base array.
  // The active-window choice and quiet-room fallback are prepared before filtering;
  // the fallback tail is used only when the 90-minute window has no usable context.
  const olderFallback = (st.recentMessages || []).filter((m) => m && !m.biliBrief && !isPlaceholderMsg(m)).slice(-8);
  const windowReadable = textOnly.length >= 4 ? textOnly : inWindow;
  const poolBase = windowReadable.length ? windowReadable : olderFallback;
  // 2026-11-23：反馈环。她自己说过的整句动作（「我在擦杯子」「收了就擦擦吧台」）如果进历史，
  // 下一轮模型读到的既是示范也是场景事实，于是继续输出同一个动作，再进历史。
  // 这类句子不进历史；被剔掉 2 条以上时补一句方向（不含动作词）。
  const ACT_WORD = /擦杯|擦擦|擦拭|洗杯|备料|理货|清点|摆杯|翻指南/;
  const actOnlySelf = (m) => {
    if (!m.isSelf) return false;
    const t = String(m.plain || m.text || '').trim();
    if (!t || t.length > 40 || !ACT_WORD.test(t)) return false;
    // 句子里还有交互内容（问句、回应对方的话）就保留
    if (/[？?]|你|吗|呢|吧|好哦|嗯/.test(t.replace(new RegExp(ACT_WORD.source, 'g'), ''))) return false;
    return true;
  };
  // 2026-11-23：光剔掉她自己的部分不够。实测历史里的「博士：你别擦杯子了」比她自己那句供给更强——
  // 它把动作和被禁止绑在一起，模型读到就去回应这个禁令（「不擦了」「放下了」），反而提得更勤。
  // 所以整段（抱怨 + 她相邻的动作句）一起剔，不留摘要。
  const complainAct = (m) => {
    if (m.isSelf) return false;
    const t = String(m.plain || m.text || '').trim();
    return t.length <= 40 && ACT_WORD.test(t) && /别|不要|不用|少|总|又|老是|怎么|干嘛/.test(t);
  };
  // 直接命中项先取快照再向两侧扩一句。原来用同一个会增长的 Set 边遍历边扩，
  // 一命中就级联把后面整段吞掉（实测 1 条种子删掉 28 条，连最新消息一起没了）。
  const seeds = [];
  poolBase.forEach((m, i) => { if (actOnlySelf(m) || complainAct(m)) seeds.push(i); });
  const drop = new Set();
  for (const i of seeds) {
    drop.add(i);
    if (i > 0) drop.add(i - 1);
    if (i + 1 < poolBase.length) drop.add(i + 1);
  }
  // 这一轮要回的那条一定留着：绑定了 seq 就保那条（它就是本轮目标），
  // 只在没绑定时才退回「最后一条非自己」。
  const wantSeq = Number(targetSeq) > 0 ? Number(targetSeq) : 0;
  if (wantSeq) {
    for (let i = poolBase.length - 1; i >= 0; i -= 1) {
      if (!poolBase[i].isSelf && Number(poolBase[i].seq) === wantSeq) { drop.delete(i); break; }
    }
  } else {
    for (let i = poolBase.length - 1; i >= 0; i -= 1) {
      if (!poolBase[i].isSelf) { drop.delete(i); break; }
    }
  }
  const poolKept = poolBase.filter((m, i) => !drop.has(i));
  const actDropped = poolBase.length - poolKept.length;
  const filteredPool = poolKept.length >= 4 ? poolKept : poolBase;
  const pool = filteredPool.length ? filteredPool : olderFallback.slice(-8);
  // Normal turns receive up to 12 messages for multi-person QQ context.
  // Clear continuations retain the 8-message cap; both paths share the 1200-char budget.
  const CONTINUE_RE = /^(?:那(?:然后|后来|现在|你呢|这|就|个呢)|然后呢|后来呢|再然后|还有呢|接着(?:说|讲)|继续(?:说|讲))|(?:你刚(?:才|刚)说|刚才那(?:个|句|件事)|你上(?:句|次说的)|前面提到的|还是刚才那个)/u;
  // 注意：这里不能用 lastIncoming —— 那个 const 在下面 memoryLines 那块才定义，
  // 在这里引用会抛 Cannot access before initialization（node --check 查不出 TDZ）。
  // 续聊判据看「这一轮要回的那条」，不是「最后一条」——群里两者经常不是同一条。
  const curInRaw = wantSeq
    ? ((st.recentMessages || []).find((m) => m && !m.isSelf && Number(m.seq) === wantSeq)
      || (st.recentMessages || []).filter((m) => m && !m.isSelf && !m.biliBrief).slice(-1)[0])
    : (st.recentMessages || []).filter((m) => m && !m.isSelf && !m.biliBrief).slice(-1)[0];
  const curIn = String((curInRaw && (curInRaw.plain || curInRaw.text)) || "").trim();
  const isContinuing = CONTINUE_RE.test(curIn) || [...curIn].length <= 6 || (/[？?]/.test(curIn) && [...curIn].length <= 12);
  const histCap = isContinuing ? 8 : 12;
  const histBudget = 1200;
  // 绑定了目标而它不在最后 histCap 条里：把它按时间位置并进窗口，
  // 否则「这一轮要回的那条」根本进不了 prompt，只能靠调用层在窗口外补一条。
  let historyAll = pool.slice(-histCap);
  if (wantSeq && !historyAll.some((m) => Number(m.seq) === wantSeq)) {
    const t = pool.find((m) => !m.isSelf && Number(m.seq) === wantSeq);
    if (t) historyAll = pool.filter((m) => historyAll.includes(m) || m === t);
  }
  const history = [];
  let histUsed = 0;
  // 从新往旧装，装不下就停（宁可少给旧的，也不截半句）
  for (let hi = historyAll.length - 1; hi >= 0; hi -= 1) {
    const m = historyAll[hi];
    const body0 = String(m.plain || m.text || "").trim();
    const cost = [...(body0.length > 200 ? body0.slice(0, 200) : body0)].length + 12;
    if (histUsed + cost > histBudget && history.length) break;
    history.unshift(m);
    histUsed += cost;
  }
  // 时间戳只在跨小时时给，其余靠顺序（[3分前] 每行都带会让模型盯着数字说事）。
  const agoLabel = (t) => {
    const d = nowMs - Number(t || nowMs);
    if (!Number.isFinite(d) || d < 3600 * 1000) return "";
    return "[" + Math.floor(d / 3600000) + "小时前] ";
  };
  const lines = history.map((m) => {
    const raw = String(m.plain || m.text || "");
    const body = raw.length > 260
      ? raw.slice(0, 120) + "……（中间 " + (raw.length - 240) + " 字省略）……" + raw.slice(-120)
      : raw;
    return agoLabel(m.time) + (m.isSelf ? selfNameV2() : displaySenderV2(m.sender)) + "：" + displayAtV2(body);
  });
  // 2026-11-23：这里原本补一句「那部分已略去」的方向提示。实测她读到「略去」就开始说
  // 「不擦了」「杯子放下了」——把被删掉的动作用否定形式补回来，反而提了。只过滤，不加任何提示。
  void actDropped;
  return { history, lines };
}
