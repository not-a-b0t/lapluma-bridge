// 唤醒限流的静态回归测试。
//
// 背景（2026-10-27 线上实测）：`maxWakePerHour` 原本对所有唤醒原因一视同仁，于是同一群里
// 几次普通概率唤醒就能把额度吃满，随后有人 @ 它、甚至控制台手动唤醒，都只能每 60s 空转重试。
// 现象是「机器人像挂了」：群 939242479 被 @ 后卡了半小时、11 条未读压着不回。
//
// 修法：高优先级唤醒（priority >= speaker，即 speaker/question/atMention/private，外加 admin）
// 跳过**小时级**限流；分钟级限流仍然对所有人生效。
//
// 这个测试不启动桥接，只对源码做结构断言 —— 防的是「以后有人把限流改回一刀切」，
// 以及 `hourBlocked` 丢掉 `!highPriority`、或重试等待仍用旧条件这类半吊子回退。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const source = fs.readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');

test('高优先级唤醒绕过小时级限流，分钟级仍生效', () => {
  assert.match(
    source,
    /const highPriority = wakePriorityV2\(reason\) >= WAKE_PRIORITY\.speaker \|\| String\(reason \?\? ''\)\.startsWith\('admin'\)/,
    '必须按 wakePriorityV2 判定高优先级，并显式放行 admin（控制台手动唤醒）',
  );
  assert.match(
    source,
    /const minuteBlocked = maxPerMinute > 0 && recentMinute >= maxPerMinute/,
    '分钟级限流应对所有原因生效',
  );
  assert.match(
    source,
    /const hourBlocked = !highPriority && maxPerHour > 0 && recentHour >= maxPerHour/,
    '小时级限流必须带 !highPriority（否则 @/提问会被随机唤醒挤掉）',
  );
  assert.match(source, /if \(minuteBlocked \|\| hourBlocked\) \{/, '两个分支要合并进同一段重试逻辑');
});

test('重试等待时间按同一套条件计算（不能一处放行、一处还按旧条件睡）', () => {
  const block = source.slice(source.indexOf('if (minuteBlocked || hourBlocked) {'));
  const seg = block.slice(0, block.indexOf('const waitMs'));
  assert.match(seg, /if \(minuteBlocked\) \{/, '分钟级重试等待应跟随 minuteBlocked');
  assert.match(seg, /if \(hourBlocked\) \{/, '小时级重试等待应跟随 hourBlocked（而不是裸的 maxPerHour 判断）');
  assert.ok(
    !/if \(maxPerHour > 0 && recentHour >= maxPerHour\) \{/.test(seg),
    '重试段不得残留旧的一刀切条件',
  );
});

test('日志能区分分钟级与小时级限流，便于现场排查', () => {
  assert.match(
    source,
    /唤醒频率超限（\$\{minuteBlocked \? '分钟级' : '小时级'\}）/,
    '日志应标明是哪一级限流触发',
  );
});
