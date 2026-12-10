// QQ 空间自动互动：盯「好友动态」里指定人的新说说，自动点赞 + 留一句评论。
//
// 为什么不用 get_qzone_msg_list：那个接口读别人的说说会返回 -10031 权限不足，
// 只能读自己的。好友动态（get_qzone_feeds）能拿到对方的 uin / key / time，
// 这三个正好是 like_qzone 需要的（tid=key, target_uin, abstime），所以走动态流。
//
// 评论由快速通道模型生成（便宜），失败就用备用短句池，绝不因为模型不可用而不评论。
import fs from 'node:fs'
import path from 'node:path'

const FALLBACK_COMMENTS = [
  '看到了。',
  '记下了。',
  '这条不错。',
  '嗯，挺好。',
  '……有点意思。',
  '收到。',
]

function loadState(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (j && typeof j === 'object' && j.handled && typeof j.handled === 'object') return j
  } catch {}
  return { handled: {} }
}

function saveState(file, state) {
  try {
    // 只留最近 500 条，防止无限增长
    const tids = Object.keys(state.handled)
    if (tids.length > 500) {
      tids.sort((a, b) => (state.handled[a] || 0) - (state.handled[b] || 0))
      for (const tid of tids.slice(0, tids.length - 500)) delete state.handled[tid]
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
  } catch {}
}

/**
 * 剥掉昵称里的 QQ 表情占位符，只留可认的字。
 * 例：「囧囧丸[em]e328164[/em]」→「囧囧丸」
 */
function cleanNick(nick) {
  return String(nick || '')
    .replace(/\[em\][^[]*\[\/em\]/gi, '')
    .replace(/\[[^\]]{1,12}\]/g, '')
    .replace(/\s+/g, '')
    .trim()
}

/**
 * 判断 a 与 b 是否有 ≥minLen 个字的连续重合。
 * 用来拦「模型把正文原句抄回来当评论」。
 * 按字逐个建锚点，命中即返回 true。
 */
function hasLongOverlap(a, b, minLen = 6) {
  const x = String(a || '').replace(/[^\p{L}\p{N}]/gu, '')
  const y = String(b || '').replace(/[^\p{L}\p{N}]/gu, '')
  if (x.length < minLen || y.length < minLen) return false
  for (let i = 0; i + minLen <= x.length; i += 1) {
    if (y.includes(x.slice(i, i + minLen))) return true
  }
  return false
}

/**
 * 取一条说说的正文，只取正文。

 *
 * 2026-12-08 事故：原实现是 `stripHtml(f.html || f.content || '')`。
 * f.html 是整块页面 HTML，剥完标签后开头是这样：
 *   「囧囧丸 08:51 每天起床先叫自己小宝贝… 展开全文 +1 羽毛笔、 ？？！！ 、 备考大体老」
 * 昵称、时间、正文、按钮文字、点赞者昵称、评论全糊在一起。
 * 结果模型把发帖人的昵称当成正文，照着复述了一遍 ——
 * 线上日志：已点赞并评论「囧囧丸 14:34 去！ 你暗恋的女孩在」→「你暗恋的女孩在叫我爸爸」
 *
 * 正确做法：优先用 f.content（SnowLuma 已经单独给好的纯正文），
 * f.html 只在 content 缺失时作降级来源，并且要先把页头（昵称+时间）剥掉。
 */
function feedText(f) {
  const content = String((f && f.content) || '').trim()
  if (content) return content
  // 降级：从 html 里剥，但先删掉 li 的头部区块（昵称、头像、时间都在里面）
  const html = String((f && f.html) || '')
  const body = html
    .replace(/<div class="f-single-head[\s\S]*?<\/div>\s*<\/div>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/展开全文|收起全文|查看全文/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return body
}

export function startQzoneAuto({ cfg, log, statePath, timeoutMs = 20000 }) {
  const c = cfg?.socialV2?.qzoneAuto
  const say = (m) => { try { log(`[qzone-auto] ${m}`) } catch {} }
  if (!c || c.enabled !== true) { say('未启用（socialV2.qzoneAuto.enabled 不是 true）'); return null }

  const snow = cfg?.snowluma || {}
  const base = String(snow.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '')
  const token = String(snow.accessTokenHttp || snow.accessToken || '')
  const targets = (Array.isArray(c.targets) && c.targets.length ? c.targets : [c.targetUin])
    .map((x) => String(x || '').trim())
    .filter(Boolean)
  if (!targets.length) { say('没有配置 targetUin，退出'); return null }

  const intervalMs = Math.max(60_000, Number(c.intervalMs) || 10 * 60_000)
  const jitterMs = Math.max(0, Math.min(300_000, Number(c.jitterMs) || 90_000))
  const feedCount = Math.max(3, Math.min(20, Number(c.feedCount) || 5))
  // 静默时段：配置成 [起, 止] 才生效；空数组 = 全天轮询
  const quiet = Array.isArray(c.quietHours) ? c.quietHours.map(Number).filter((n) => Number.isFinite(n)) : [1, 8]
  const quietText = (Array.isArray(quiet) && quiet.length === 2 && Number.isFinite(quiet[0]) && Number.isFinite(quiet[1]) && quiet[0] !== quiet[1])
    ? `静默 ${quiet[0]}–${quiet[1]} 点`
    : '全天轮询'
  const maxPerRun = Math.max(1, Math.min(5, Number(c.maxPerRun) || 2))
  const maxAgeMs = Math.max(3600_000, Number(c.maxAgeMs) || 3 * 24 * 3600_000)
  const dryRun = c.dryRun === true
  const commentEnabled = c.commentEnabled !== false
  // 2026-12-08 用户口径：不需要每条都回。
  // 点赞是低打扰动作，照旧每条都点；评论才是会刷屏的那个，所以只对评论做节流：
  //   commentEvery  —— 每 N 条说说才评论 1 条（默认 2，设 1 = 恢复每条都评）
  //   commentGapMs  —— 两次评论之间至少隔多久（默认 30 分钟）
  const commentEvery = Math.max(1, Math.min(20, Number(c.commentEvery) || 2))
  const commentGapMs = Math.max(0, Number(c.commentGapMs) || 30 * 60_000)
  const state = loadState(statePath)

  async function call(action, body) {
    const res = await fetch(`${base}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    let j = null
    try { j = JSON.parse(text) } catch {}
    if (!res.ok || j?.retcode !== 0) {
      throw new Error(`${action} 失败: HTTP ${res.status} retcode=${j?.retcode} ${j?.wording || text.slice(0, 100)}`)
    }
    return j.data
  }

  // 4 条通道全失败时要等满 60 秒（每条 15 秒超时），下一个说说再来一遍。
  // 连续 3 次全失败说明上游都不可用，30 分钟内直接用备用短句，不再空等（2026-12-06）。
  let commentFails = 0
  let commentColdUntil = 0
  async function makeComment(post) {
    if (Date.now() < commentColdUntil) {
      return FALLBACK_COMMENTS[Math.floor(Math.random() * FALLBACK_COMMENTS.length)]
    }    const fast = cfg?.socialV2?.fastReply || {}
    const vision = cfg?.socialV2?.vision || {}
    const fb = vision.fallback || {}
    const dsh = cfg?.dsh || {}
    // 按「便宜且确定可用」的顺序挑通道。
    // 注意 cfg.dsh.baseUrl 是 DSH 自己的 web 端口（不是模型 API），不能直接拿来调；
    // 本地 8326 网关是我们自己起的视觉/文本出口，它已经剥过 <think>，最稳，排第一。
    const candidates = [
      { base: 'http://127.0.0.1:8326', key: 'local', model: 'glm-4.1v-thinking-flash', tag: 'gateway' },
      { base: fast.baseUrl, key: fast.apiKey, model: fast.model, tag: 'fastReply' },
      { base: vision.baseUrl, key: vision.apiKey, model: vision.model, tag: 'vision' },
      { base: fb.baseUrl, key: fb.apiKey, model: fb.model, tag: 'vision.fallback' },
    ].filter((c) => c.base && c.key && c.model && !/:6792(\/|$)/.test(String(c.base)))

    const prompt =
      `你是「羽毛笔」，性格冷淡、话很少、偶尔有点温柔，不说套话、不卖萌、不感叹。\n` +
      `下面是朋友刚发的 QQ 空间说说：\n"""${post.text.slice(0, 200)}"""\n` +
      `请用她的口吻留一句评论。要求：\n` +
      `1. 8~16 个汉字，一句话，不要标点以外的符号；\n` +
      `2. 不要「唉」「哦」「啊」这类语气词开头；\n` +
      `3. 不要问句，不要表情，不要引号，不要解释；\n` +
      `风格示例：「手柄早坏早换。」「三天太久了。」「等着吧。」「我这儿也有一个。」\n` +
      `只输出这一句评论。`

    // 区分两种失败：
    //   unavailable —— 通道全挂了，退回备用短句（还是要回一句，不然等于没功能）；
    //   rejected    —— 有通道出了话，但内容不合规（复述昵称/照抄正文/太短），
    //                 这种情况绝不能拿备用短句顶上。用户口径是「不需要每条都回」，
    //                 模型说不出人话时就干脆不评，别用一句套话糊过去。
    let rejected = 0
    for (const c of candidates) {
      try {
        const res = await fetch(String(c.base).replace(/\/+$/, '') + '/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + c.key },
          body: JSON.stringify({
            model: c.model,
            max_tokens: 900,
            temperature: 0.9,
            messages: [{ role: 'user', content: prompt }],
          }),
          signal: AbortSignal.timeout(15000),
        })
        if (!res.ok) { say(`评论通道 ${c.tag} HTTP ${res.status}`); continue }
        const j = await res.json()
        let t = String(j?.choices?.[0]?.message?.content || '')
        // 带思考的模型会把思维链写进 content：剥掉 <think>…</think>，优先取 <answer>
        t = t.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
        const ans = t.match(/<answer>([\s\S]*?)<\/answer>/i)
        if (ans) t = ans[1]
        t = t.replace(/<\/?answer>/gi, '').replace(/["「」“”\n]/g, '').trim()
        // 明显是思维链残留（模型没给答案）就当失败，换下一条通道
        if (!t || /用户现在|需要模拟|先看|首先|好的，我/.test(t)) { say(`评论通道 ${c.tag} 只给了思考没有答案`); continue }
        // 收尾：去掉语气词开头、只留第一句、限长
        t = t.replace(/^(?:唉|哦|啊|嗯|诶|呀)[，,、\s]*/u, '')
        t = (t.split(/[。！？!?；;\n]/)[0] || t).trim()
        t = t.replace(/[，,、\s]+$/u, '').trim()
        if (t.length > 18) t = t.slice(0, 18)
        // 2026-12-08：两道内容校验。事故当天模型把发帖人的昵称当成正文复述了一遍，
        // 等于在人家说说底下念人家网名。真出问题时要在这里拦，不能指望提示词。
        const nickCore = cleanNick(post.nickname)
        if (nickCore && t.includes(nickCore)) { rejected += 1; say(`评论通道 ${c.tag} 复述了发文者昵称，丢弃`); continue }
        if (hasLongOverlap(t, post.text, 6)) { rejected += 1; say(`评论通道 ${c.tag} 照抄了正文，丢弃`); continue }
        if (t.length >= 4) { commentFails = 0; return t }
      } catch (e) { say(`评论通道 ${c.tag} 失败：` + (e?.message ?? e)) }
    }
    // 有通道出了话但全被判不合规 → 这条不评，别用备用短句糊过去
    if (rejected > 0) { say(`这条说说 ${rejected} 个通道的内容不合规，跳过不评`); return null }
    commentFails += 1
    if (commentFails >= 3) {
      commentFails = 0
      commentColdUntil = Date.now() + 30 * 60 * 1000
      say(`评论通道连续 3 次全失败，30 分钟内改用备用短句`)
    }
    return FALLBACK_COMMENTS[Math.floor(Math.random() * FALLBACK_COMMENTS.length)]
  }

  let running = false
  function inQuietHours(now = new Date()) {
    const h = now.getHours()
    const [from, to] = quiet
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false
    return from < to ? (h >= from && h < to) : (h >= from || h < to)
  }
  async function poll(opts = {}) {
    const manual = opts.manual === true
    if (running) return { ok: false, acted: 0, message: '正在处理上一条' }
    if (!manual && inQuietHours()) { say('静默时段，跳过本轮'); return { ok: true, acted: 0, message: '' } }
    running = true
    let acted = 0
    let alreadyDone = false
    try {
      const feeds = await call('get_qzone_feeds', { count: feedCount })
      const list = Array.isArray(feeds?.feeds) ? feeds.feeds : []
      const now = Date.now()
      const ageLimit = manual ? Math.max(maxAgeMs, 24 * 3600_000) : maxAgeMs
      const mine = list.filter((f) => f && f.key && targets.includes(String(f.uin)) &&
        Number(f.time) > 0 && now - Number(f.time) * 1000 <= ageLimit)
      // 手动触发时，若最新一条已经处理过，如实告诉调用方，别假装又点了一次
      if (manual && mine.length && state.handled[mine[0].key]) alreadyDone = true
      const fresh = mine.filter((f) => !state.handled[f.key]).slice(0, maxPerRun)

      if (!fresh.length) return { ok: true, acted: 0, alreadyDone, message: alreadyDone ? '最新一条已经赞过了' : '没看到新说说' }
      for (const f of fresh) {
        // 2026-12-08：只取正文，绝不拿整块 html。原来的 f.html 会把昵称+时间+评论一起喂给模型。
        const text = feedText(f)
        const body = { tid: String(f.key), target_uin: String(f.uin), abstime: Number(f.time) || 0 }
        // 「有没有正文可评论」必须看原始 f.content，不能用 feedText 的返回值判。
        // 坑：feedText 在没有 content 时会从 html 降级剥，而纯图说说的 html 剥完仍剩按钮文字
        // 和点赞者昵称，长度 ≥ 2 就会被误判成「有正文」—— 实测就是这样把一条纯图说说评论了。
        const rawContent = String((f && f.content) || '').trim()
        const hasText = rawContent.length >= 2
        const imageCount = Array.isArray(f.images) ? f.images.length : 0
        const skipComment = !hasText
        // 「不需要每条都回」：点赞照旧，评论按两条闸门放行。
        // 闸门一：计数节流，每 commentEvery 条才评一次；
        // 闸门二：距上次评论不足 commentGapMs 就不评。
        // 计数器与上次评论时间都落在 state 里，重启后不会归零重来。
        state.seen = (Number(state.seen) || 0) + 1
        const countOk = state.seen % commentEvery === 0
        const gapOk = (Date.now() - (Number(state.lastCommentAt) || 0)) >= commentGapMs
        const wantComment = commentEnabled && !skipComment && countOk && gapOk
        const skipReason = !commentEnabled ? '评论已关闭'
          : skipComment ? '没有正文（纯图/广告）'
            : !countOk ? `计数节流（第 ${state.seen} 条，每 ${commentEvery} 条评一次）`
              : !gapOk ? '距上次评论太近'
                : ''
        if (dryRun) {
          const preview = wantComment ? await makeComment({ text, nickname: f.nickname }) : null
          const what = !wantComment ? '（' + skipReason + '）'
            : preview ? ' + 评论「' + preview + '」'
              : '（模型内容不合规，跳过）'
          say(`[dry-run] ${f.uin} img=${imageCount}「${text.slice(0, 30)}」→ 点赞${what}`)
          state.handled[f.key] = now
          saveState(statePath, state)
          acted += 1
          continue
        }
        try {
          await call('like_qzone', body)
          let commented = false
          let why = skipReason
          if (wantComment) {
            const text2 = await makeComment({ text, nickname: f.nickname })
            // makeComment 返回 null = 有通道回了话但内容不合规（复述昵称/照抄正文/太短）。
            // 这种情况不评论 —— 用户口径是「不需要每条都回」，也绝不拿套话糊过去。
            if (!text2) {
              why = '模型内容不合规'
            } else {
              try {
                await call('comment_qzone', { ...body, content: text2 })
                commented = true
                state.lastCommentAt = Date.now()
              } catch (e) { say('评论失败：' + (e?.message ?? e)); why = '评论接口失败' }
              if (commented) say(`已点赞并评论 ${f.uin}「${text.slice(0, 20)}」→ ${text2}`)
            }
          }
          if (!commented) say(`已点赞 ${f.uin} img=${imageCount}「${text.slice(0, 20) || '(纯图)'}」（${why}，未评论）`)
          state.handled[f.key] = now
          saveState(statePath, state)
          acted += 1
        } catch (e) {
          say('点赞失败：' + (e?.message ?? e))
        }
      }
      return { ok: true, acted, alreadyDone, message: acted ? `处理了 ${acted} 条` : '没处理成' }
    } catch (e) {
      say('轮询失败：' + (e?.message ?? e))
      return { ok: false, acted, alreadyDone, message: '拉取动态失败：' + (e?.message ?? e) }
    } finally {
      running = false
    }
  }

  // 用 setTimeout 自排程而不是 setInterval：每次间隔加一点随机抖动，
  // 避免「整点整分准点请求」这种一眼假的机器节奏，长期也更不容易被风控盯上。
  let timer = null
  const schedule = () => {
    const wait = intervalMs + Math.floor(Math.random() * jitterMs)
    timer = setTimeout(() => {
      void poll().finally(schedule)
    }, wait)
    timer.unref?.()
  }
  schedule()
  say(`已启动：目标 ${targets.join('/')}，间隔 ${Math.round(intervalMs / 1000)}s+抖动 ${Math.round(jitterMs / 1000)}s，` +
    `${quietText}，${dryRun ? 'dry-run ' : ''}${commentEnabled ? `点赞+评论（每 ${commentEvery} 条评 1 次，间隔≥${Math.round(commentGapMs / 60000)} 分钟）` : '只点赞'}`)
  setTimeout(() => { void poll() }, 15000).unref?.()
  // trigger：聊天里被点名时立即跑一次（忽略静默时段），返回结果供桥接回话
  return { poll, trigger: () => poll({ manual: true }), stop: () => clearTimeout(timer) }
}
