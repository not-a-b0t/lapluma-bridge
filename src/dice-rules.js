// 骰子规则：文本识别、表达式求值和回复文案。随机数仍在原调用点按原顺序消耗。
// 群聊路由、暗骰投递、状态和预算都由桥接层处理。

// ===== 骰子（2026-11-17，参考海豹核心 / Dice! 的常用指令集）=====
function diceRnd(n) { return Math.floor(Math.random() * n) + 1; }

// 解析并掷：支持 1d100、3d6+2、4d6k3、4d6q3、d20kh、d20kl、4d6dl1、4d6dh1、
// b/b3（奖励骰）、p/p4（惩罚骰）、纯算式、1d100<=50（COC 检定）
export function rollDiceExpr(raw) {
  let s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s) return { ok: false };
  s = s.replace(/[＋]/g, '+').replace(/[－]/g, '-').replace(/[×]/g, '*').replace(/[÷]/g, '/');
  if (s.length > 60) return { ok: false };

  // 检定：1d100<=50 / d100<=50 / ra50
  const chk = /^(?:(\d*)d(\d+)|)<=(\d+)$/.exec(s);
  if (chk) {
    const sides = Number(chk[2] || 100);
    const target = Number(chk[3]);
    if (sides < 2 || sides > 1000 || target < 1 || target > 100) return { ok: false };
    const roll = diceRnd(sides);
    const pass = roll <= target;
    const hard = roll <= Math.floor(target / 2);
    const ext = roll <= Math.floor(target / 5);
    const crit = roll === 1;
    const fumble = roll === 100 || (target < 50 && roll >= 96);
    return { ok: true, kind: 'check', total: roll, target, pass, hard, ext, crit, fumble, detail: 'D' + sides + '=' + roll + '/' + target };
  }

  // 奖励骰 / 惩罚骰
  const bp = /^([bp])(\d*)$/.exec(s);
  if (bp) {
    const n = Number(bp[2] || 1);
    if (n < 1 || n > 10) return { ok: false };
    const tens = [];
    for (let i = 0; i <= n; i++) tens.push(Math.floor(Math.random() * 10));
    const unit = Math.floor(Math.random() * 10);
    const cands = tens.map((t) => { const v = t * 10 + unit; return v === 0 ? 100 : v; });
    const pick = bp[1] === 'b' ? Math.min(...cands) : Math.max(...cands);
    return {
      ok: true, kind: bp[1] === 'b' ? 'bonus' : 'penalty', total: pick,
      detail: 'D100=' + pick + (bp[1] === 'b' ? '（奖励 ' : '（惩罚 ') + tens.join(' ') + '）',
    };
  }

  // 主表达式：NdM + 取高/低 + 加减
  const m = /^(\d*)d(\d+)((?:kh|kl|dh|dl|k|q)(\d*))?([+-]\d+)?$/.exec(s);
  if (m) {
    let count = Math.min(100, Math.max(1, Number(m[1] || 1)));
    // d20kh / d20kl 不带数量时按 DND 优势/劣势理解：掷两个取一
    if (/^(kh|kl)$/i.test(String(m[3] || '')) && count < 2) count = 2;
    const sides = Number(m[2]);
    if (sides < 2 || sides > 100000) return { ok: false };
    const opRaw = m[3] || '';
    const opN = Number(m[4] || 1);
    const mod = Number(m[5] || 0);
    const rolls = [];
    for (let i = 0; i < count; i++) rolls.push(diceRnd(sides));
    let used = rolls.slice();
    let keepNote = '';
    if (opRaw) {
      const sorted = rolls.slice().sort((a, b) => b - a); // 降序
      if (/^k/.test(opRaw)) { used = sorted.slice(0, opN); keepNote = '取高' + opN; }
      else if (/^q/.test(opRaw)) { used = sorted.slice(-opN); keepNote = '取低' + opN; }
      else if (/^dh/.test(opRaw)) { used = sorted.slice(0, Math.max(0, count - opN)); keepNote = '去高' + opN; }
      else if (/^dl/.test(opRaw)) { used = sorted.slice(0, Math.max(0, count - opN)); keepNote = '去低' + opN; }
    }
    const total = used.reduce((a, b) => a + b, 0) + mod;
    const detail = count + 'd' + sides + '=[' + rolls.join(',') + ']' + (keepNote ? ' ' + keepNote + '→[' + used.join(',') + ']' : '') + (mod ? (mod > 0 ? '+' + mod : String(mod)) : '') + '=' + total;
    return { ok: true, kind: 'plain', total, rolls, used, detail, count, sides, one: count === 1 && sides === 100 ? total : null };
  }

  // 纯算式（把 dN 当骰子展开）
  if (/^[\d+\-*/().d\s]+$/.test(s) && /d/i.test(s) === false) {
    if (!/^[\d+\-*/().]+$/.test(s)) return { ok: false };
    try {
      // eslint-disable-next-line no-new-func
      const v = Function('"use strict";return (' + s + ')')();
      if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false };
      return { ok: true, kind: 'calc', total: Math.round(v), detail: s + '=' + Math.round(v) };
    } catch { return { ok: false }; }
  }

  // d50 * 3 + 2 这类混合：把 dN 换成掷点结果后求值
  if (/(^|[^a-z])d\d+/i.test(s) && /^[\d+\-*/().d]+$/.test(s)) {
    const parts = [];
    const src = s.replace(/\d*d(\d+)/gi, (mm, n) => {
      const sides = Number(n);
      if (sides < 2 || sides > 100000) return '0';
      const r = diceRnd(sides);
      parts.push(r);
      return '(' + r + ')';
    });
    try {
      // eslint-disable-next-line no-new-func
      const v = Function('"use strict";return (' + src + ')')();
      if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false };
      return { ok: true, kind: 'calc', total: Math.round(v), detail: s + '=[' + parts.join(',') + ']=' + Math.round(v) };
    } catch { return { ok: false }; }
  }

  return { ok: false };
}

// 判断一条消息是不是在要骰子
export function isDiceRequestV2(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 60) return false;
  // 显式指令：.r / .roll / .rd / .rh / .ra / .rc / .dice / .骰
  if (/^[.。]\s*(?:roll|rhd|rh|rd|ra|rc|dice|骰|r)(?=\s|\d|[bdp]|$)/i.test(t)) return true;
  if (/\d*d\d+\s*(?:优势|劣势)/i.test(t)) return true;
  // 骰子表达式本体：1d100 / 3d6+2 / d20 / 4d6k3
  if (/(^|[\s，,：:])d\d+([+\-]|$|\s|，|,|的|吧|呢|！|!|？|\?)/i.test(t)) return true;
  if (/(^|[\s，,：:])\d+d\d+(kh|kl|k|q|dh|dl)?\d*([+\-]\d+)?\s*$/i.test(t)) return true;
  // 自然语言
  if (/掷(个|一?下|一?次|一?把|一?颗|个骰子|骰子|骰)|roll\s*(个|一下)?\s*(d\d|\d+d\d)|骰(一下|一个|个|点)|来(个|一)?(骰子|骰)|随机数/.test(t)) return true;
  return false;
}

// 从文本里抠出要掷的表达式；没有就按默认 d100
// 从一段文字里抠出骰子表达式本体；后面跟的中文当原因丢掉
function siftDiceExprV2(s) {
  const bare = String(s || '').trim();
  let m = /^(b\d{0,2}|p\d{0,2})(?=$|[\s，,。！？])/i.exec(bare);
  if (m) return m[1];
  m = /^\d*d\d+(?:(?:kh|kl|dh|dl|k|q)\d{0,3})?(?:[+\-*/]\d+(?:\.\d+)?)*(?:<=|>=|<|>)\d+/i.exec(bare)
    || /^\d*d\d+(?:(?:kh|kl|dh|dl|k|q)\d{0,3})?(?:[+\-*/]\d+(?:\.\d+)?)*/i.exec(bare);
  if (m && m[0]) return m[0];
  m = /^[\d+\-*/().\s]+/.exec(bare);
  if (m && m[0].trim()) return m[0].trim();
  return bare;
}

export function extractDiceExprV2(text) {
  const t = String(text || '').trim();
  // .ra / .rc：抓第一个数字当目标值，抓不到就按 D100 掷
  if (/^[.。]\s*(?:ra|rc)/i.test(t)) {
    const n = /(\d+)/.exec(t);
    return n ? '1d100<=' + n[1] : '1d100';
  }
  // d20优势 / 2d20劣势
  const adv = /(\d*)d(\d+)\s*(优势|劣势)/i.exec(t);
  if (adv) return (adv[1] || '1') + 'd' + adv[2] + (adv[3] === '优势' ? 'kh' : 'kl');
  // .r / .roll / .rd / .rh 等前缀
  let cmd = /^[.。]\s*(?:roll|rhd|rh|rd|dice|骰|r)\s*(.*)$/i.exec(t);
  if (!cmd) cmd = /^(?:roll|rhd|rh|rd|dice|骰)\s+(.*)$/i.exec(t);
  if (cmd) {
    const rest = String(cmd[1] || '').trim();
    if (!rest) return '1d100';
    return siftDiceExprV2(rest);
  }
  // 没有前缀的裸表达式
  const sifted = siftDiceExprV2(t);
  if (sifted && /d\d+/i.test(sifted)) return sifted;
  const num = /(\d+)\s*(?:面|点)/.exec(t);
  if (num) return '1d' + num[1];
  return '1d100';
}

// 把结果说成人话
export function diceFlavorV2(r, expr, why) {
  const whyTxt = why ? '（' + String(why).slice(0, 12) + '）' : '';
  if (r.kind === 'check') {
    if (r.crit) return whyTxt + '大成功。1/' + r.target + '……这运气你自己都不敢信吧';
    if (r.fumble) return whyTxt + '大失败。' + r.total + '……';
    if (r.ext) return whyTxt + r.total + '，极难成功';
    if (r.hard) return whyTxt + r.total + '，困难成功';
    if (r.pass) return whyTxt + r.total + '，过了';
    return whyTxt + r.total + '，没过';
  }
  const v = r.total;
  if (r.kind === 'calc') return whyTxt + v;
  if (v === 1) return whyTxt + '1。……';
  if (v === 100) return whyTxt + '100。';
  if (/d100$/i.test(expr) || r.one) {
    if (v <= 5) return whyTxt + v + '。手气不错';
    if (v >= 96) return whyTxt + v + '。……这骰子该换了';
  }
  return whyTxt + v;
}

