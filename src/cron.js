// 极简 cron 解析器 —— 给「定时任务」用。
//
// 只支持标准 5 段式：分 时 日 月 周
//   0 8 * * *      每天 8:00
//   */30 * * * *   每 30 分钟
//   30 9 * * 1-5   工作日 9:30
//   0 0 1 * *      每月 1 号 0:00
//
// 支持的写法：`*`、`a`、`a-b`、`a,b,c`、`*/N`、`a-b/N`、`a/N`
// 不支持：秒级、`L`/`W`/`#` 这类 Quartz 扩展、`?`。
//
// Vixie cron 语义（Windows 上没有 cron，这里按 POSIX 老规矩来）：
//   · 「日」和「周」都写了具体值时，**两者取或** —— 只要有一个命中就算当天要跑。
//     这条很容易被写错（以为是与），所以在 parse 结果里显式标出 domAny/dowAny。
//
// 为什么不用现成的库：桥接是零新增依赖的（package.json 里没有 node-cron 之类），
// 而这里的用法只需要「算下一次触发时间」，不涉及调度线程/时区库。

const FIELD_RANGES = {
  minute: [0, 59],
  hour: [0, 23],
  dayOfMonth: [1, 31],
  month: [1, 12],
  dayOfWeek: [0, 7] // 7 与 0 等价（周日），解析后统一归一成 0
};

const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/**
 * 解析单个字段为有序数字集合。
 * @returns {{ values: number[], isWildcard: boolean }}
 */
function parseField(field, spec, label) {
  const [min, max] = spec;
  const raw = String(field ?? '').trim();
  if (!raw) throw new Error(`cron 字段「${label}」为空`);
  const isWildcard = raw === '*';
  const out = new Set();

  for (const part of raw.split(',')) {
    const chunk = part.trim();
    if (!chunk) throw new Error(`cron 字段「${label}」里有空项（连续逗号或结尾逗号）`);

    // step：形如 X-Y/N、*/N、X/N
    let step = 1;
    let body = chunk;
    const slash = chunk.indexOf('/');
    if (slash >= 0) {
      body = chunk.slice(0, slash);
      const stepRaw = chunk.slice(slash + 1).trim();
      step = Number(stepRaw);
      if (!Number.isInteger(step) || step <= 0) {
        throw new Error(`cron 字段「${label}」的步长「${stepRaw}」不是正整数`);
      }
    }

    let lo;
    let hi;
    if (body === '*') {
      lo = min;
      hi = max;
    } else {
      const dash = body.indexOf('-', 1); // -1 开头是负数，这里范围是正整数，跳过第一个字符
      if (dash > 0) {
        lo = resolveToken(body.slice(0, dash), label);
        hi = resolveToken(body.slice(dash + 1), label);
      } else {
        lo = resolveToken(body, label);
        // X/N 在 POSIX 里表示 X-max/N；单个数字不带斜杠就是精确值。
        hi = slash >= 0 ? max : lo;
      }
    }
    if (lo < min || hi > max || lo > hi) {
      throw new Error(`cron 字段「${label}」的范围 ${body} 超出有效区间 ${min}-${max}`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }

  if (!out.size) throw new Error(`cron 字段「${label}」没有解析出任何值：${raw}`);
  return { values: [...out].sort((a, b) => a - b), isWildcard };
}

/** 把 8/sun 这类数字或名字 token 归一成数字。 */
function resolveToken(token, label) {
  const t = String(token).trim().toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  const table = label === 'dayOfWeek' ? DOW_NAMES : MONTH_NAMES;
  if (t in table) return table[t];
  throw new Error(`cron 字段「${label}」里有无法识别的值「${token}」（数字或三字母英文缩写之外的写法不支持）`);
}

/**
 * 解析完整 cron 表达式。
 * @returns {{ minute:number[], hour:number[], dayOfMonth:number[], month:number[], dayOfWeek:number[], domAny:boolean, dowAny:boolean, raw:string }}
 */
export function parseCron(expr) {
  const raw = String(expr ?? '').trim();
  if (!raw) throw new Error('cron 表达式为空');
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron 表达式必须是 5 段（分 时 日 月 周），实际 ${parts.length} 段：「${raw}」`);
  }
  const minute = parseField(parts[0], FIELD_RANGES.minute, '分');
  const hour = parseField(parts[1], FIELD_RANGES.hour, '时');
  const dom = parseField(parts[2], FIELD_RANGES.dayOfMonth, '日');
  const month = parseField(parts[3], FIELD_RANGES.month, '月');
  const dow = parseField(parts[4], FIELD_RANGES.dayOfWeek, '周');
  // 周字段里 7 归一成 0（都是周日），否则 0 和 7 会变成两个不同的"周日"。
  const dowValues = [...new Set(dow.values.map((v) => (v === 7 ? 0 : v)))].sort((a, b) => a - b);
  return {
    minute: minute.values,
    hour: hour.values,
    dayOfMonth: dom.values,
    month: month.values,
    dayOfWeek: dowValues,
    domAny: dom.isWildcard,
    dowAny: dow.isWildcard,
    raw
  };
}

/** 只校验，不返回结果（控制台输入时用）。 */
export function validateCron(expr) {
  parseCron(expr);
  return true;
}

/**
 * 当天是否命中「日」或「周」条件（Vixie 取或语义）。
 */
function dayMatches(spec, date) {
  const domHit = spec.dayOfMonth.includes(date.getDate());
  const dowHit = spec.dayOfWeek.includes(date.getDay());
  if (spec.domAny && spec.dowAny) return true;
  if (spec.domAny) return dowHit;
  if (spec.dowAny) return domHit;
  return domHit || dowHit;
}

/**
 * 计算下一次触发时间。
 * @param expr cron 表达式
 * @param from 起算点（默认现在）；结果严格晚于它
 * @param maxDays 最多往前找多少天（默认 4 年，够覆盖 2/29 这类罕见日期）
 * @returns {Date|null} null 表示这个表达式永远不可能触发（例如 * * 30 2 *）
 */
export function nextRun(expr, from = Date.now(), maxDays = 366 * 4) {
  const spec = parseCron(expr);
  // 从「下一整分钟」开始找：cron 精确到分钟，秒位没有意义。
  const start = new Date(Number(from) + 60000);
  start.setSeconds(0, 0);
  const cursor = new Date(start.getTime());
  const limit = new Date(Number(from) + maxDays * 86400000);

  while (cursor <= limit) {
    if (spec.month.includes(cursor.getMonth() + 1) && dayMatches(spec, cursor)) {
      for (const h of spec.hour) {
        for (const m of spec.minute) {
          const t = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), h, m, 0, 0);
          if (t.getTime() > Number(from)) return t;
        }
      }
    }
    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }
  return null;
}

/** 中文摘要，给控制台列表显示。 */
export function describeCron(expr) {
  let spec;
  try {
    spec = parseCron(expr);
  } catch (error) {
    return `（无效：${error?.message ?? error}）`;
  }
  const time = spec.hour.length === 24
    ? `每 ${spec.minute.join('、')} 分钟`
    : `每天 ${spec.hour.map((h) => `${String(h).padStart(2, '0')}:${spec.minute.map((m) => String(m).padStart(2, '0')).join('/')}`).join('、')}`;

  const domLabel = spec.domAny ? '' : `${spec.dayOfMonth.join('、')} 号`;
  const dowLabel = spec.dowAny ? '' : `周${spec.dayOfWeek.map((d) => '日一二三四五六'[d]).join('、')}`;
  const monthLabel = spec.month.length === 12 ? '' : `${spec.month.join('、')} 月`;

  const dayParts = [];
  if (spec.domAny && spec.dowAny) dayParts.push('每天');
  else if (!spec.domAny && !spec.dowAny) dayParts.push(`${domLabel}或${dowLabel}`);
  else if (!spec.domAny) dayParts.push(domLabel);
  else dayParts.push(dowLabel);

  if (spec.hour.length === 1 && spec.minute.length === 1) {
    return `${monthLabel ? monthLabel + ' ' : ''}${dayParts.join('')} ${String(spec.hour[0]).padStart(2, '0')}:${String(spec.minute[0]).padStart(2, '0')}`;
  }
  return `${monthLabel ? monthLabel + ' ' : ''}${dayParts.join('')} ${time}`.trim();
}
