// 快速通道的「直调工具」：画图 / 搜索 / 提醒 / B站总结。
//
// 这些操作原本都靠拉起完整 agent（读整段上下文 + 加载全部工具 schema）来完成，
// 但实际只需要一次模块调用。抽出来之后：
//   · bridge.js 少 250+ 行
//   · 每个工具可以单独改、单独测，不会牵动主流程
//
// 依赖全部由 bridge.js 注入（保持单向依赖：模块不 import bridge）。

import fs from 'node:fs';
import { mediaSendOutcome } from './media-console.js';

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
    fastReplyKeyV2,
    parseChatCompletion,
    getSocialV2State,
    roleSnapshot,
    roleAppearance,
    selfNameV2,
    archiveMemory,
    fetchInboundMediaToFile,
    beginMediaTrace = () => () => {},
  } = deps;

  // 动作/构图参考图：把「本条消息自带的图、引用的那张图」落盘成临时文件，
  // 交给 8899 的第二/第三张参考图位。落盘目录由 bridge 侧管理（state/tmp-draw）。
  async function collectActionRefs(key, cur) {
    if (typeof fetchInboundMediaToFile !== 'function') return [];
    const out = [];
    const push = (m) => {
      for (const md of (m?.media || [])) {
        const kind = String(md?.kind || '');
        if (kind !== 'image') continue;
        out.push(md);
      }
    };
    push(cur);
    // 被引用的那条：如果本轮引用的就是别人发的图，也拿来做动作参考
    if (cur && cur.quoteTargetIsSelf) {
      const st = getSocialV2State(key);
      const rows = st.recentMessages || [];
      const idx = rows.lastIndexOf(cur);
      for (let i = idx - 1; i >= 0 && i >= idx - 3; i -= 1) {
        const m = rows[i];
        if (m && !m.isSelf && (m.media || []).length) { push(m); break; }
      }
    }
    const files = [];
    for (const md of out.slice(0, 2)) {
      try {
        const saved = await fetchInboundMediaToFile(key, md);
        if (saved) files.push(saved);
      } catch (e) { log(`[fast] ${key} 动作参考图取回失败：${e?.message ?? e}`); }
    }
    return files;
  }

  // 发图后写会话历史：不写的话下一轮她不知道刚发过图，会重复画、也会答非所问。
  function noteDrawnV2(key, caption) {
    try {
      const st = getSocialV2State(key);
      const txt = '[图片] ' + String(caption || '').slice(0, 40);
      st.recentMessages.push({ seq: (st.lastUnreadSeq || 0) + 1, messageId: null, sender: typeof selfNameV2 === 'function' ? selfNameV2() : '我', userId: null, text: txt, plain: txt, tail: txt, quoteTargetIsSelf: false, isOwner: false, isSelf: true, viaFast: true, media: [], hasMedia: false, forwardIds: [], hasForward: false, time: Date.now() });
      if (typeof archiveMemory === 'function') archiveMemory(key, txt);
    } catch {}
  }

  // 生图资源索引：每个角色卡自己声明身份参考图与外观，不硬编码任何一个角色。
  const DRAW_INDEX_FILE = 'C:/qq-bridge/roles/refs/draw-index.json';
  let drawIndexCache = { mtimeMs: 0, data: null };
  function drawIndex() {
    try {
      const st = fs.statSync(DRAW_INDEX_FILE);
      if (drawIndexCache.data && drawIndexCache.mtimeMs === st.mtimeMs) return drawIndexCache.data;
      const raw = JSON.parse(fs.readFileSync(DRAW_INDEX_FILE, 'utf8'));
      drawIndexCache = { mtimeMs: st.mtimeMs, data: raw };
      return raw;
    } catch {
      return null;
    }
  }
  // 取某个角色卡的资源声明（没有就返回 null，由调用方决定降级还是报缺失）
  function drawResourceOf(roleName) {
    const idx = drawIndex();
    if (!idx || !roleName) return null;
    const row = idx[String(roleName)];
    if (!row || typeof row !== 'object') return null;
    return row;
  }

  // 搜索专用：最近几条入站里优先挑「带搜索意图」的那条。
  // 2026-12-07：实际事故里 search 取到了更早的一条无关消息（日志 09:38:05 搜「数据库又坏了」，
  // 而当轮说的是「你这服务器今天是来渡劫的吧」）——只取「最后一条」会被后插的闲聊带偏。
  function incomingSearchText(key) {
    try {
      const st = getSocialV2State(key);
      const ins = (st.recentMessages || []).filter((m) => m && !m.isSelf && !m.biliBrief).slice(-5).reverse();
      for (const m of ins) {
        const t = String(m?.plain || m?.text || '').trim();
        if (t && /(?:搜|查|搜索|百度|谷歌|天气|几度|汇率|金价|股价|比分|票价|新闻)/.test(t)) return t;
      }
      const f = ins[0] || {};
      return String(f.plain || f.text || '').trim();
    } catch {
      return '';
    }
  }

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

  // 让模型用自己的话说一句（搜索复述等）。复用快线线路，失败返回空串由调用方兜底。
  async function askModelToSay(factLine, instruction, maxTokens = 600) {
    try {
      const cfg = getCfg();
      const fr = cfg.socialV2?.fastReply || {};
      const key0 = typeof fastReplyKeyV2 === 'function' ? fastReplyKeyV2() : fastProviderKeyV2();
      const chain = [{ model: fr.model, baseUrl: fr.baseUrl, apiKey: key0 }]
        .concat(Array.isArray(fr.fallbackChain) ? fr.fallbackChain : [])
        .filter((x) => x && x.model && x.baseUrl && (x.apiKey || key0));
      for (const c of chain.slice(0, 3)) {
        try {
          const res = await fetch(String(c.baseUrl).replace(/\/+$/, '') + '/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + String(c.apiKey || key0) },
            body: JSON.stringify({
              model: String(c.model),
              messages: [
                { role: 'system', content: '你在扮演《明日方舟》的「羽毛笔」（拉菲艾拉），在多索雷斯自己开的酒吧当调酒师。说话短、口语、像 QQ 上打字，不用书面语，不列条目，不贴链接。' },
                { role: 'user', content: factLine + '\n\n' + instruction },
              ],
              stream: false,
              max_tokens: maxTokens,
              temperature: 0.7,
            }),
            signal: AbortSignal.timeout(30000),
          });
          const j = await parseChatCompletion(res);
          const out = String(j?.choices?.[0]?.message?.content || '').trim().replace(/^["“」『]+|["“」』]+$/g, '').trim();
          if (out) return out.slice(0, 200);
        } catch (error) {
          log('[fast] 复述失败（' + c.model + '）：' + String(error?.message ?? error).slice(0, 60));
        }
      }
      return '';
    } catch {
      return '';
    }
  }

  // 画图：快速通道模型写 SVG → 本地渲染 → 发图
  // 角色外貌从 roles/refs/arknights/character-lib.json 的 feature 字段取，避免模型自由发挥。
  const CHAR_LIB_FILE = 'C:/qq-bridge/roles/refs/arknights/character-lib.json';
  let charLibCache = null;
  function charLib() {
    if (charLibCache) return charLibCache;
    try {
      const arr = JSON.parse(fs.readFileSync(CHAR_LIB_FILE, 'utf8'));
      charLibCache = Array.isArray(arr) ? arr.filter((x) => x && x.name) : [];
    } catch {
      charLibCache = [];
    }
    return charLibCache;
  }
  function featureOf(name) {
    const hit = charLib().find((x) => String(x.name) === String(name));
    return hit ? String(hit.feature || '').trim() : '';
  }
  // 认要画谁：自画像 → 当前角色卡（不写死名字）；否则按角色名最长命中。
  // instruction 只传「当前这一条」指令，不能把引用素材里的「你自己」也算进来。
  const SELF_SUBJECT_RE = /自画像|画(?:一|个|张|下)?\s*你|你的?(?:样子|长相|本人)|画自己|用你自己|以你(?:本人)?为(?:参考|依据|基准)|参考图.{0,6}用你(?:自己)?|角色描述用你自己/;
  const NEG_SELF_RE = /(?:别|不要|不用)\s*(?:画|用)\s*你/;
  // 当前角色的外貌：只从角色卡正文取（bridge 注入的 roleAppearance），不在代码或索引里存副本。
  function currentAppearance() {
    try { return typeof roleAppearance === 'function' ? String(roleAppearance() || '').trim() : ''; } catch { return ''; }
  }
  function drawSubject(instruction, role) {
    const t = String(instruction || '');
    if (NEG_SELF_RE.test(t)) return null;
    if (SELF_SUBJECT_RE.test(t)) {
      const name = String(role || '').trim();
      if (!name) return null;
      const res = drawResourceOf(name) || {};
      return { name, feature: currentAppearance(), identityRef: String(res.identityRef || '').trim(), current: true };
    }
    const names = charLib().map((x) => String(x.name)).filter((n) => n && n.length >= 2).sort((a, b) => b.length - a.length);
    for (const n of names) if (t.includes(n)) return { name: n, feature: featureOf(n), identityRef: '', current: false };
    return null;
  }
  function pickSvg(msg) {
    for (const raw of [String(msg?.content || ''), String(msg?.reasoning_content || '')]) {
      const i = raw.indexOf('<svg');
      const j = raw.lastIndexOf('</svg>');
      if (i >= 0 && j > i && j - i >= 500) return raw.slice(i, j + 6);
    }
    return '';
  }
  // 真生图：本机 8899（gpt-image-2.6）。
  // 自画像/点名角色带 identityRef 时走 self（图生图），否则走 default（文生图）。
  // 画风判定在 fast-tools 做（这里能看见当前指令与素材的优先级），img_service 只按枚举拼装。
  const STYLE_OFF_RE = /真人|摄影|cosp(?:lay)?|照片|实拍|写实/i;
  const STYLE_ON_RE = /沿用(?:参考图|原图|原画风)|和(?:参考图|原图)(?:一样|相同)的画风|保持原来?画风/i;
  // 2026-12-09：风格枚举扩到 7 种。旧版只有 reference（沿用参考图）/ requested（按你说的画）/ 空，
  // 于是「水彩」「赛璐璐」「像素」「厚涂」这些说法全都掉进空枚举，提示词层拿不到画风。
  // 这里的判据只看「用户点名了哪种画风」，命中就把它作为一段明确约束写进 prompt。
  const STYLE_KINDS = [
    { id: 'anime',     re: /日系|番剧|动画风|二次元|赛璐璐|cel|anime/i,                       line: '画风：日系动画风格，干净线条、平涂上色、清晰轮廓。' },
    { id: 'watercolor',re: /水彩|水粉|晕染|淡彩/i,                                             line: '画风：水彩，湿边过渡自然、留白呼吸感、笔触可见。' },
    { id: 'thick',     re: /厚涂|油画|笔刷|painterly|impasto/i,                                 line: '画风：厚涂，笔触厚重、体积感强、色块堆叠。' },
    { id: 'pixel',     re: /像素|pixel|8bit|16bit/i,                                           line: '画风：像素画，硬边、有限调色板、无抗锯齿。' },
    { id: 'ink',       re: /水墨|国画|墨色|写意/i,                                              line: '画风：水墨，墨色浓淡层次、宣纸质感、留白。' },
    { id: 'photo',     re: /真人|摄影|照片|实拍|写实|photo|realistic/i,                         line: '画风：写实摄影，真实光影、浅景深、自然质感。' },
    { id: 'sketch',    re: /素描|线稿|铅笔|草稿|sketch|lineart/i,                               line: '画风：线稿，单色线条、无填充或极简阴影。' },
  ];
  function styleModeOf(instruction) {
    const t = String(instruction || '');
    if (STYLE_ON_RE.test(t)) return 'reference';
    for (const k of STYLE_KINDS) if (k.re.test(t)) return k.id;
    return '';
  }
  function styleLineOf(instruction) {
    const t = String(instruction || '');
    if (STYLE_ON_RE.test(t)) return '';
    for (const k of STYLE_KINDS) if (k.re.test(t)) return k.line;
    return '';
  }
  // 提示词分段拼装：用途/画幅 → 场景构图 → 主体动作 → 光影画风 → 图内文字 → 硬约束。
  // 2026-12-04：上一版是把整段话塞给模型再 slice(0,800) 硬切，等于没有结构、还可能切掉半句。
  // 现在空段不输出，超预算时按「硬约束 > 图内文字 > 主体 > 场景 > 光影」顺序保留。
  const TEXT_HINT_RE = /(?:写上|写着|标题|大字|文字|字幕|logo|logo|招牌|标语|字是|显示.{0,6}字)/i;
  const PORTRAIT_RE = /头像|立绘|半身|胸像/;
  const POSTER_RE = /海报|封面|宣传图|banner/i;
  // 剥掉「帮我画张…」这类指令外壳，只留画面内容；引号里的字单独抽出来当图内文字。
  // 只吃「画/生成/出」和量词，不吃「海报/头像/立绘」这类内容词 —— 吞掉它们会让用途判定失效。
  // 2026-12-09：旧正则两处会吞内容词，实测都翻过车：
  //   ① 量词含「个/只/条/棵/位」——「画一张她们三个人一起吃饭的画面」被剥成「面」，
  //      「个」吃掉了「三个人」的「个」；
  //   ② 前导「@?[汉字]{1,12}」本意是剥开头的昵称，但它不带 @ 也能匹配，
  //      第二遍循环时把「她们三个人一起吃饭的」当成昵称，再让「画」接上，整句被吃光。
  // 现在：昵称必须带 @；量词只留「张/幅」；画种词只认「图/图片/照片」——
  // 「海报/头像/立绘」是用途词，吞掉它们会让用途判定失效（旧版注释里已写明这点）。
  const DRAW_PREFIX_RE = /^(?:@[^\s@]{1,12}\s*)?(?:帮我|给我|替我|麻烦你|请)?\s*(?:画|生成|出)(?:一?[张幅])?(?:图|图片|照片)?[，,：:]?\s*/;
  // 「上面写…」这类位置/动作提示不该留在主体段里（只在抽到引号文字时才剥，避免误伤正常描述）。
  const TEXT_LEAD_RE = /[，,]?\s*(?:上面|下面|中间|顶部|底部|旁边|边上)?\s*(?:写|写着|写有|加上|加个|标注|标上|印上)着?[^，。；]*/g;
  function stripDrawPrefix(s) {
    let t = String(s || '').trim();
    for (let i = 0; i < 2; i += 1) {
      const next = t.replace(DRAW_PREFIX_RE, '').trim();
      if (next === t || !next) break;
      t = next;
    }
    return t || String(s || '').trim();
  }
  function quotedWords(s) {
    const out = [];
    for (const m of String(s || '').matchAll(/[「『“"]([^」』”"]{1,40})[」』”"]/g)) out.push(m[1]);
    return out;
  }
  // 2026-12-09：镜头与光线从描述里抽出来单独成段。旧版全靠模型从「主体与动作」里自己体会，
  // 「傍晚的光」「低角度仰拍」这类词被埋在长句里，实测出图基本无视。
  const SHOT_RE = /(?:俯拍|仰拍|平视|鸟瞰|特写|近景|中景|全景|远景|大远景|全身|半身|胸像|侧脸|正面|背面|四分之三|低角度|高角度|广角|长焦|鱼眼)/;
  const LIGHT_RE = /(?:逆光|侧光|顶光|底光|顺光|柔光|硬光|散射光|黄昏|傍晚|日落|日出|晨光|夕阳|月光|夜色|霓虹|烛光|灯光|光斑|剪影|高对比|低对比|阴影)/;
  // 负面词按画种给：人像最常翻车的是手和眼，场景最常翻车的是多余主体与文字。
  function negativeOf(isSelf, hasPeople, hasText) {
    // 自画像的「不许改设定」是最高优先级，放最前；其余按翻车频率排。
    const base = [];
    if (isSelf) base.push('换脸', '改变发型', '改变瞳色');
    base.push('低分辨率', '模糊', '噪点', '畸形肢体', '多余的手指', '扭曲的脸');
    if (hasText) base.push('乱码文字', '重复文字');
    else base.push('任何文字', '水印');
    if (!hasPeople) base.push('多余的人物');
    return base.slice(0, 10).join('、');
  }
  function buildDrawPrompt(desc, subject, material, isSelf) {
    const raw = String(desc || '').trim();
    const d0 = stripDrawPrefix(raw);
    const words = quotedWords(d0);
    // 引号里那串字已经单独拎到「图内文字」段，主体段就不要重复它了。
    let d = d0;
    for (const w of words) d = d.split('「' + w + '」').join('').split('“' + w + '”').join('');
    if (words.length) d = d.replace(TEXT_LEAD_RE, '');
    d = d.replace(/[，,；;]\s*[，,；;]+/g, '，').replace(/[，,；;\s]+$/, '').trim();
    if (!d) d = raw;
    const seg = [];
    const usage = POSTER_RE.test(raw) ? '用途：竖版海报/封面，上方留出标题空间。'
      : PORTRAIT_RE.test(raw) ? '用途：头像/半身立绘，主体居中，背景简洁。' : '';
    if (usage) seg.push({ k: 'usage', v: usage, w: 3 });
    if (material) seg.push({ k: 'scene', v: '场景与构图（按这段参考取景，不要照它的语气）：' + material, w: 2 });
    seg.push({ k: 'subject', v: '主体与动作：' + d, w: 4 });
    if (subject && subject.feature && !isSelf) seg.push({ k: 'look', v: '角色可辨识特征（照这个画，不要改设定）：' + subject.feature, w: 3 });
    if (words.length) {
      seg.push({ k: 'text', v: '图内文字（逐字照写，不增删字符，位置居中不遮挡主体）：' + words.map((x) => '「' + x + '」').join(' / ') + '。除这几处外不添加任何其他文字。', w: 5 });
    } else if (TEXT_HINT_RE.test(d)) {
      seg.push({ k: 'text', v: '图内文字：只渲染上面明确给出的字，逐字照写、不增删；除该处外不添加任何文字。', w: 2 });
    }
    // 2026-12-09：新增三段 —— 画风、镜头与光线、负面词。
    // 旧版只有 usage/scene/subject/look/text/rule 六段，权重手写 3/4/5/6，
    // 「水彩」「仰拍」「逆光」这类词只能埋在主体段里，模型基本无视。
    const styleLine = styleLineOf(raw);
    if (styleLine) seg.push({ k: 'style', v: styleLine, w: 4 });
    const shot = SHOT_RE.exec(raw);
    const light = LIGHT_RE.exec(raw);
    if (shot || light) {
      const parts = [];
      if (shot) parts.push('景别与机位：' + shot[0] + '。');
      if (light) parts.push('光线：' + light[0] + '。');
      seg.push({ k: 'camera', v: parts.join(''), w: 4 });
    }
    const multi = /他们|两人|三人|一群|人群|大家/.test(d);
    seg.push({ k: 'rule', v: '硬约束：按描述构图，不添加水印、标签、边框' + (multi ? '。' : '；画面只有一个主体，不出现多余人物。'), w: 6 });
    seg.push({ k: 'negative', v: '不要出现：' + negativeOf(isSelf, multi, words.length > 0) + '。', w: 3 });
    // 按权重保留，超 900 字先裁权重最低的
    let keep = seg.slice();
    const lenOf = (arr) => arr.reduce((n, x) => n + [...x.v].length + 1, 0);
    // 2026-12-09：预算 900 → 1100，因为多了画风/镜头/负面三段。
    // 负面段设为不可裁（w=99）：它是质量底线，裁掉比少说一句画风更糟。
    const negative = keep.find((x) => x.k === 'negative');
    if (negative) negative.w = 99;
    while (lenOf(keep) > 1100 && keep.length > 2) {
      let minIdx = 0;
      for (let i = 1; i < keep.length; i += 1) if (keep[i].w < keep[minIdx].w) minIdx = i;
      keep.splice(minIdx, 1);
    }
    return keep.map((x) => x.v).join('\n');
  }

  async function drawWithImageService(key, text, subject, material = '', actionRefs = [], trace = () => {}) {
    const t0 = Date.now();
    const identityRef = String(subject?.identityRef || '').trim();
    const isSelf = Boolean(identityRef) || (Array.isArray(actionRefs) && actionRefs.length > 0);
    if (subject?.current && !identityRef && actionRefs.length === 0) {
      // 明确要求用她本人作参考，但角色卡没有登记参考图：显式报缺失，不静默套别的图。
      log(`[fast] ${key} 生图：角色「${subject.name}」没有登记参考图，未走图生图`);
    }
    const mode = isSelf ? 'self' : 'default';
    const desc = String(text)
      .replace(/^(?:@?[\u4e00-\u9fa5A-Za-z0-9_]{1,12}\s*)?(?:帮我|给我|替我|麻烦你)?\s*(?:画|生成|出)(?:一?[张幅])?(?:图|图片|照片)?[，,：:]?\s*/, '')
      .trim();
    const prompt = buildDrawPrompt(desc, subject, material, isSelf);
    try {
      const r = await fetch('http://127.0.0.1:8899/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt, mode, identityRef: identityRef || undefined, actionRefs: actionRefs.length ? actionRefs : undefined, styleMode: styleModeOf(text) }),
        signal: AbortSignal.timeout(180000),
      });
      const j = await r.json().catch(() => ({}));
      if (!j || !j.ok || !j.base64) {
        log(`[fast] ${key} 生图服务没给图：${String(j?.error || j?.message || r.status).slice(0, 160)}`);
        trace('generation', 'failed');
        return false;
      }
      trace('generation', 'ok');
      const buf = Buffer.from(j.base64, 'base64');
      const mime = buf[0] === 0x89 ? 'image/png' : (buf[0] === 0xff ? 'image/jpeg' : 'image/webp');
      let sent = null;
      try {
        sent = await sendLocalMediaV2(key, buf, { kind: 'image', mime, caption: '', timeoutMs: 180000, skipGate: true });
      } catch (error) {
        log(`[fast] ${key} 生图发不出去：${error?.message ?? error}`);
        const outcome = mediaSendOutcome(error);
        trace('send', outcome);
        return outcome === 'send_unknown' || outcome === 'limited';
      }
      trace('send', mediaSendOutcome(null, sent));
      noteDrawnV2(key, prompt);
      log(`[fast] ${key} 生图完成 ${j.width}x${j.height} ${Math.round(buf.length / 1024)}KB ${j.seconds}s mode=${mode}${sent?.messageId ? ' msg=' + sent.messageId : ''} 总耗时${Date.now() - t0}ms`);
      return true;
    } catch (error) {
      log(`[fast] ${key} 生图异常：${error?.message ?? error}`);
      trace('generation', 'failed');
      return false;
    }
  }
  // 引用素材恢复：只取「本条指令明确指向」的那一条，不把最近三条一起拼。
  // 规则（GPT 评审后定）：当前条是指令区；引用她自己那条 = 回溯锚点，跳过她的正文，
  // 只在锚点前最近三条同一发送者的入站里找描述；首版只在恰好一条符合时使用。
  const VISUAL_HINT_RE = /(?:坐|站|躺|躺|趴|姿势|镜头|机位|俯拍|仰拍|视角|构图|画面|背景|地板|光线|景别|特写|全身|上半身|姿势|双腿|手臂|头发|服装|穿|衣|鞋|袜|配饰|手持)/;
  // 只有「引用的是她自己那一句」可解析：消息里存了 quoteTargetIsSelf，
  // 而没存被引用者是谁。其余引用一律不猜，宁可按当前条画。
  function pickQuotedMaterial(st, cur) {
    if (!cur || !cur.quoteTargetIsSelf) return '';
    const rows = st.recentMessages || [];
    const idx = rows.lastIndexOf(cur);
    if (idx < 0) return '';
    const curSender = String(cur.userId || '');
    const back = [];
    for (let i = idx - 1; i >= 0 && back.length < 6; i -= 1) {
      const m = rows[i];
      if (!m || m.isSelf) continue;
      if (curSender && String(m.userId || '') !== curSender) continue;
      back.push(m);
    }
    const hits = back.filter((m) => {
      const t = String(m.plain || m.text || '').trim();
      return t.length >= 40 && VISUAL_HINT_RE.test(t);
    });
    if (hits.length !== 1) return '';
    return String(hits[0].plain || hits[0].text || '').trim().slice(0, 800);
  }
  async function draw(key) {
    const cfg = getCfg();
    const text = incomingText(key);
    if (!text) return false;
    const fr = cfg.socialV2?.fastReply || {};
    const role = typeof roleSnapshot === 'function' ? roleSnapshot(key) : '';
    const subject = drawSubject(text, role);
    const stForDraw = getSocialV2State(key);
    const lastIn = (stForDraw.recentMessages || []).filter((m) => !m.isSelf && !m.biliBrief).slice(-1)[0];
    const material = pickQuotedMaterial(stForDraw, lastIn);
    const trace = beginMediaTrace('fast_draw');
    const actionRefs = await collectActionRefs(key, lastIn);
    trace('input', subject?.identityRef || actionRefs.length ? 'reference' : subject?.current ? 'reference_missing' : 'ready');
    const wantSvg = /svg|矢量图?|线条图/i.test(text);
    const sys = '你是插图机器人。根据描述生成一个简洁完整的 SVG（viewBox 0 0 900 900，配色克制，线条干净），控制在 9000 字符以内。只输出 SVG 代码本身，不要解释，不要 markdown 代码块。';
    let user = text;
    if (material) user += '\n\n引用素材（按这里的姿势/镜头/背景画，不要照它的语气）：' + material;
    if (subject && subject.feature) user += '\n\n角色外貌（照这个画，不要改设定）：' + subject.feature;
    const cands = [];
    const seen = new Set();
    const pushCand = (x) => {
      if (!x || !x.apiKey || !x.baseUrl || !x.model) return;
      const k = String(x.model) + '|' + String(x.baseUrl);
      if (seen.has(k)) return;
      seen.add(k);
      cands.push({ baseUrl: String(x.baseUrl).replace(/\/+$/, ''), apiKey: String(x.apiKey), model: String(x.model) });
    };
    // 实测（2026-11-27）：glm-5.3 正文直出完整 SVG；gemini/deepseek 推理型只回 reasoning_content。
    pushCand({ baseUrl: fr.baseUrl, apiKey: (typeof fastReplyKeyV2 === 'function' ? fastReplyKeyV2() : fastProviderKeyV2()), model: 'glm-5.3' });
    pushCand({ baseUrl: fr.baseUrl, apiKey: (typeof fastReplyKeyV2 === 'function' ? fastReplyKeyV2() : fastProviderKeyV2()), model: 'gemini-4-hydrogen' });
    pushCand({ baseUrl: fr.baseUrl, apiKey: (typeof fastReplyKeyV2 === 'function' ? fastReplyKeyV2() : fastProviderKeyV2()), model: fr.model });
    for (const f of (Array.isArray(fr.fallbackChain) ? fr.fallbackChain : [])) pushCand(f);
    if (!cands.length) { trace('generation', 'skipped'); return false; }
    // 不再预先发「画着呢」：引用/资源/配额可能还没校验通过，先说这句话等于承诺没发生的事。
    if (!wantSvg) {
      if (await drawWithImageService(key, text, subject, material, actionRefs, trace)) return true;
      trace('fallback', 'svg');
      log(`[fast] ${key} 生图没成，退回 SVG`);
    }
    const t0 = Date.now();
    // 并发抢答：谁先给出完整 SVG 就用谁，其余立即取消。实测最慢的一条也不该拖到 4 分钟。
    const acs = [];
    const svg = await new Promise((resolve) => {
      const pool = cands.slice(0, 2);
      let pending = pool.length;
      let settled = false;
      const finish = (v) => { if (settled) return; settled = true; resolve(v); };
      for (const c of pool) {
        const ac = new AbortController();
        acs.push(ac);
        const timer = setTimeout(() => { try { ac.abort(); } catch {} }, 110000);
        (async () => {
          try {
            const res = await fetch(c.baseUrl + '/chat/completions', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.apiKey },
              body: JSON.stringify({
                model: c.model,
                messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
                stream: false,
                max_tokens: 12000,
              }),
              signal: ac.signal,
            });
            const body = await parseChatCompletion(res);
            const out = pickSvg(body?.choices?.[0]?.message || {});
            if (out) {
              log(`[fast] ${key} 画图：${c.model} 出图（${out.length} 字，${Date.now() - t0}ms${subject ? '，' + subject.name : ''}）`);
              finish(out);
              return;
            }
            log(`[fast] ${key} 画图：${c.model} 没给出完整 SVG（${Date.now() - t0}ms）`);
          } catch (error) {
            log(`[fast] ${key} 画图：${c.model} 请求失败：${error?.message ?? error}`);
          } finally {
            clearTimeout(timer);
            pending -= 1;
            if (pending <= 0) finish('');
          }
        })();
      }
    });
    for (const ac of acs) { try { ac.abort(); } catch {} }
    if (!svg) {
      trace('generation', 'failed');
      log(`[fast] ${key} 画图：候选线路都没给出 SVG`);
      try { await replyText(key, '描到一半卡住了，等我再弄弄。'); } catch {}
      return true;
    }
    trace('generation', 'ok');
    const png = await renderSvgPng(svg, { width: 900, height: 900, label: 'draw' }).catch(() => null);
    if (!png || !png.length) {
      trace('render', 'failed');
      log(`[fast] ${key} 画图：SVG 渲染失败`);
      try { await replyText(key, '画好了但传不出去，等我再弄弄。'); } catch {}
      return true;
    }
    trace('render', 'ok');
    let sentSvg = null;
    try {
      sentSvg = await sendLocalMediaV2(key, png, { kind: 'image', mime: 'image/png', caption: '', timeoutMs: 120000, skipGate: true });
    } catch (error) {
      log(`[fast] ${key} SVG 发不出去：${error?.message ?? error}`);
      const outcome = mediaSendOutcome(error);
      trace('send', outcome);
      return outcome === 'send_unknown';
    }
    trace('send', mediaSendOutcome(null, sentSvg));
    noteDrawnV2(key, text);
    log(`[fast] ${key} SVG 已生成并发送（${Math.round(png.length / 1024)} KB${sentSvg?.messageId ? ' msg=' + sentSvg.messageId : ''}）`);
    return true;
  }

  // 搜索：只取资料，交给模型用自己的话讲一句；绝不把「标题/链接/摘要」原样发出去。
  // 2026-12-07：原来这里 join 成三条结果直接 replyText，人设全丢、还刷三条链接。
  async function search(key) {
    const text = incomingSearchText(key);
    const query = text
      .replace(/^(?:你|能不能|可以|能|可不可以|帮我|给我|替我|帮忙|麻烦你)?\s*(?:搜|查|搜索|百度|谷歌)(?:一下|一搜|一?个)?\s*/u, '')
      .replace(/[。！？!?]+$/u, '')
      .trim();
    if (!query || query.length > 80) return false;
    const out = await webSearch(query, { maxResults: 5 });
    const results = Array.isArray(out?.results) ? out.results.slice(0, 3) : [];
    if (!results.length) {
      await replyText(key, `没搜到「${query}」的结果。`);
      return true;
    }
    if (typeof askModelToSay !== 'function') {
      await replyText(key, String(results[0].snippet || results[0].title || '').slice(0, 120));
      return true;
    }
    const facts = results
      .map((r) => String(r.title || '') + '：' + String(r.snippet || r.content || r.summary || ''))
      .filter((x) => x.length > 6)
      .join('\n')
      .slice(0, 900);
    const said = await askModelToSay(
      '刚才有人问「' + query + '」，你顺手查到了这些资料：\n' + facts,
      '按你的人设，用一两句话把查到的东西讲给他听（不超过 40 字）。不要列条目、不要贴链接、不要说「根据资料」。查到的数字要准确。',
      600,
    );
    await replyText(key, said || String(results[0].snippet || results[0].title || '').slice(0, 120));
    log(`[fast] ${key} 搜索「${query}」由模型复述（${out?.provider || '?'}，${results.length} 条）`);
    return true;
  }

  // 提醒：解析「N 点 / N 分钟后 / 明天 N 点」→ addReminder
  const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  function cnToNum(raw) {
    const s = String(raw || '').trim();
    if (!s) return -1;
    if (/^\d+$/.test(s)) return Number(s);
    if (s === '十') return 10;
    if (/^十[一二三四五六七八九]$/.test(s)) return 10 + CN_DIGIT[s[1]];
    if (/^[一二三四五六七八九]十$/.test(s)) return CN_DIGIT[s[0]] * 10;
    if (/^[一二三四五六七八九]十[一二三四五六七八九]$/.test(s)) return CN_DIGIT[s[0]] * 10 + CN_DIGIT[s[2]];
    if (/^[零一二三四五六七八九]$/.test(s)) return CN_DIGIT[s];
    return -1;
  }
  // 2026-11-27：原来只认阿拉伯数字，「明天十点记得叫我」解析不出，直接回「说个时间」——太卡。
  function parseRemindAt(text, now) {
    const inMin = /(\d{1,4}|[一二三四五六七八九十]{1,3})\s*分钟?后/.exec(text);
    if (inMin) {
      const n = cnToNum(inMin[1]);
      if (n > 0) return now.getTime() + n * 60 * 1000;
    }
    const hm = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(text);
    const cnClock = /([零一二三四五六七八九十\d]{1,3})\s*点\s*(半|([零一二三四五六七八九十\d]{1,3})\s*分?)?/.exec(text);
    let hh = -1;
    let mm = 0;
    if (hm) { hh = Number(hm[1]); mm = Number(hm[2]); }
    else if (cnClock) {
      hh = cnToNum(cnClock[1]);
      if (cnClock[2] === '半') mm = 30;
      else if (cnClock[3] !== undefined) mm = Math.max(0, cnToNum(cnClock[3]));
    }
    if (/(?:今晚|晚上|下午|傍晚|夜里)/.test(text) && hh >= 0 && hh < 12) hh += 12;
    if (/(?:凌晨|早上|上午|清早)/.test(text) && hh === 12) hh = 0;
    if (!(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59)) return 0;
    const target = new Date(now);
    target.setHours(hh, mm, 0, 0);
    const dayOff = /后天/.test(text) ? 2 : (/明天|明早|明晚/.test(text) ? 1 : 0);
    if (dayOff) target.setDate(target.getDate() + dayOff);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    return target.getTime();
  }
  async function remind(key) {
    const text = incomingText(key);
    const now = new Date();
    const at = parseRemindAt(text, now);
    if (!at && /(晚点|待会|一会儿|过会儿|等下|回头|过两天|过几天|下周|周末|月底|下班|到家|睡醒|忙完)/.test(text)) {
      await replyText(key, '大概几点？说个准的，我好定。');
      return true;
    }
    if (!at) {
      await replyText(key, '要提醒什么？说个时间，比如「提醒我 8 点吃药」或「20 分钟后提醒我喝水」。');
      return true;
    }
    const content = text
      .replace(/提醒我|设(?:一?个)?提醒|定(?:一?个)?闹钟|叫我起|到点告诉我|记得叫我|叫我一下|叫我一声|喊我一下|喊我一声/gu, '')
      .replace(/^(?:明天|后天|今晚|今天晚上|明早|明晚)\s*/u, '')
      .replace(/^[，,。\s]+/u, '')
      .replace(/[，,。\s]+$/u, '')
      .trim();
    if (!content || /^(?:一下|一声)?$/.test(content)) {
      addReminder({ key, at, text: '叫你' });
      const w0 = new Date(at);
      const p0 = (n) => String(n).padStart(2, '0');
      await replyText(key, `好，${p0(w0.getHours())}:${p0(w0.getMinutes())} 叫你。`);
      return true;
    }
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

  return { incomingText, incomingSearchText, replyText, draw, search, remind, bili, drawSubject, featureOf };
}