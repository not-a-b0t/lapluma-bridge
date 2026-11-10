// cron 解析器自检（纯函数，不碰网络/文件系统/时间之外的东西）。
import { describeCron, nextRun, parseCron, validateCron } from '../src/cron.js';

let pass = 0;
let fail = 0;
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`); }
  else { fail += 1; console.error(`  ❌ ${name}`); }
}

console.log('## 解析');
{
  const s = parseCron('0 8 * * *');
  ok(s.minute.length === 1 && s.minute[0] === 0, '分钟字段 = [0]');
  ok(s.hour.length === 1 && s.hour[0] === 8, '小时字段 = [8]');
  ok(s.domAny && s.dowAny, '日/周都是通配');

  const s2 = parseCron('*/30 9-18 * * 1-5');
  ok(JSON.stringify(s2.minute) === '[0,30]', '*/30 → [0,30]');
  ok(s2.hour[0] === 9 && s2.hour.at(-1) === 18 && s2.hour.length === 10, '9-18 → 10 个值');
  ok(!s2.dowAny && JSON.stringify(s2.dayOfWeek) === '[1,2,3,4,5]', '周一到周五');
  // 日字段是 `*`：domAny 必须为 true，否则 dayMatches 会把「*」当成"限定了每一天"，
  // 于是「工作日任务」在周六周日也会跑（Vixie 语义下这是错的）。
  ok(s2.domAny && !s2.dowAny, '日字段是通配符 → domAny=true、dowAny=false');

  const s3 = parseCron('0 0 * * 7');
  ok(s3.dayOfWeek.length === 1 && s3.dayOfWeek[0] === 0, '周日 7 归一成 0');

  const s4 = parseCron('0 9 * jan-mar *');
  ok(JSON.stringify(s4.month) === '[1,2,3]', '月份名字 jan-mar 解析正确');

  const s5 = parseCron('5,10,15 * * * *');
  ok(JSON.stringify(s5.minute) === '[5,10,15]', '列表写法');

  const s6 = parseCron('0 12 1-7/2 * *');
  ok(JSON.stringify(s6.dayOfMonth) === '[1,3,5,7]', '范围+步长');
}

console.log('## 校验失败路径');
for (const [expr, needle] of [
  ['0 8', '5 段'],
  ['', '为空'],
  ['0 8 * *', '5 段'],
  ['60 8 * * *', '超出'],
  ['0 24 * * *', '超出'],
  ['*/0 * * * *', '步长'],
  ['a 8 * * *', '无法识别'],
  ['0 8,, * * *', '空项']
]) {
  let msg = '';
  try { validateCron(expr); } catch (e) { msg = e.message; }
  ok(msg.includes(needle), `「${expr || '(空)'}」被拒：${msg.slice(0, 30)}`);
}

console.log('## 下一次触发');
{
  const from = new Date('2026-10-28T21:00:00'); // 周三
  const t1 = nextRun('0 8 * * *', from);
  ok(t1 instanceof Date && t1.getHours() === 8 && t1.getMinutes() === 0, '每天 8 点 → 明早 8:00');
  ok(t1 > from, '严格晚于起算点');

  const from2 = new Date('2026-10-28T21:00:00');
  const t2 = nextRun('30 9 * * 1-5', from2);
  ok(t2.getDay() >= 1 && t2.getDay() <= 5, '工作日任务落在周一到周五');

  // 起算点正好是触发时刻：应该给下一次，而不是当前这次
  const exact = new Date('2026-10-29T08:00:00');
  const t3 = nextRun('0 8 * * *', exact);
  ok(t3 && t3.getTime() === new Date('2026-10-30T08:00:00').getTime(), '起算点=触发点时给下一次');

  // 每 30 分钟
  const t4 = nextRun('*/30 * * * *', new Date('2026-10-28T21:07:00'));
  ok(t4 && t4.getHours() === 21 && t4.getMinutes() === 30, '*/30 从 21:07 → 21:30');

  // 永不触发（2 月 30 号）
  const t5 = nextRun('* * 30 2 *', from, 400);
  ok(t5 === null, '2/30 这种日期返回 null 而不是死循环');

  // 每月 1 号
  const t6 = nextRun('0 0 1 * *', from);
  ok(t6 && t6.getDate() === 1 && t6.getHours() === 0, '每月 1 号');
}

console.log('## Vixie 取或语义');
{
  // 同时限定「日」和「周」：命中任意一个就跑
  const spec = parseCron('0 0 15 * 1'); // 15 号 或 周一
  ok(!spec.domAny && !spec.dowAny, '两者都受限时 domAny/dowAny 都为 false');
  const from = new Date('2026-10-28T12:00:00'); // 周三
  const t = nextRun('0 0 15 * 1', from);
  // 2026-11-02 是周一，早于 11-15，所以应该先命中周一
  ok(t && t.getDate() === 2 && t.getMonth() === 10, `15号或周一 → 先命中周一（实际 ${t?.toLocaleDateString('zh-CN')}）`);
}

console.log('## 中文描述');
{
  ok(describeCron('0 8 * * *') === '每天 08:00', '每天 8 点');
  ok(describeCron('*/30 * * * *').includes('每 0、30 分钟'), '每 30 分钟');
  ok(describeCron('30 9 * * 1-5').includes('周一、二、三、四、五'), '工作日');
  ok(describeCron('0 0 1 * *').includes('1 号'), '每月 1 号');
  ok(describeCron('0 8 * jan *').includes('1 月'), '月份名字');
  ok(describeCron('垃圾').includes('无效'), '无效表达式给可读摘要而不是抛错');
}

console.log(`\n${fail === 0 ? '✅ 全部通过' : '❌ 有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
