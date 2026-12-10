// 唤醒限流的静态回归测试。
//
// 2026-12-04 修订：线上现在用的是**一段合并条件** —— 分钟级与小时级任一超限就延后重试，
// 当年那套「高优先级绕过小时级」的 highPriority / minuteBlocked / hourBlocked 分支已经不在代码里了。
// 原来这个测试守的是一堆已经不存在的变量名，所以从它复活起就一直是红的。
// 现在改成守**实际在跑的行为**：
//   · 两个窗口任一超限都要进入延后重试，不能直接丢枪（丢枪会让 timeout 唤醒停在无定时器的静默态）
//   · 重试等待必须按同一套窗口条件算
//   · 单次重试上限 60 秒，不许一口气睡满一小时错过中途可用窗口
//   · 日志能看出还要等多久、是哪个会话、什么原因
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const source = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');

test('任一限流生效都会延后重试，而不是直接丢枪', () => {
  assert.match(
    source,
    /\(maxPerMinute > 0 && recentMinute >= maxPerMinute\) \|\| \(maxPerHour > 0 && recentHour >= maxPerHour\)/,
    '分钟级与小时级限流必须合并判定；任一超限都要进入延后重试',
  );
  assert.match(
    source,
    /st\.rateLimitRetryTimer = setTimeout\(\(\) => \{/,
    '超限必须安排重试定时器，不能只 return',
  );
});

test('重试等待时间按同一套窗口条件计算（不能一处放行、一处还按旧条件睡）', () => {
  const from = source.indexOf('let retryAfterMs = 0;');
  assert.ok(from > 0, '找不到 retryAfterMs 计算段');
  const seg = source.slice(from, source.indexOf('const waitMs', from));
  assert.match(seg, /if \(maxPerMinute > 0 && recentMinute >= maxPerMinute\) \{/, '分钟级重试等待要跟随分钟级判定');
  assert.match(seg, /if \(maxPerHour > 0 && recentHour >= maxPerHour\) \{/, '小时级重试等待要跟随小时级判定');
  assert.match(seg, /60000 - \(now - times\[0\]\) \+ 500/, '分钟级按最旧一条算出窗口剩余');
  assert.match(seg, /3600000 - \(now - times\[0\]\) \+ 500/, '小时级按最旧一条算出窗口剩余');
  assert.ok(seg.indexOf('Math.max(retryAfterMs') > 0, '两个窗口要取较大值，不能后算的覆盖先算的');
});

test('单次重试上限 60 秒，避免睡满一小时错过中途可用窗口', () => {
  assert.match(source, /const waitMs = Math\.min\(60000, Math\.max\(1000,/, '单次重试应夹在 1~60 秒之间');
});

test('超限日志带等待秒数、会话 key 与唤醒原因', () => {
  assert.match(
    source,
    /唤醒频率超限，\$\{Math\.round\(waitMs \/ 1000\)\}s 后重试 \$\{key\}（\$\{reason\}）/,
    '日志要能让现场直接判断是哪个会话、因为什么、还要等多久',
  );
});
