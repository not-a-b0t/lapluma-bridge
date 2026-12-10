// 2026-12-01：persona.config.prefix 解析后 12,119 字符，**不含任何 {{变量}}**。
// 11-25 用户明确要求删掉「You are a coding agent powered by the {{model}} model.」那一行，
// 从此 {{model}} 不再出现在有效 prefix 里。旧断言 assert.match(prefix, /{{model}}/) 是过期要求。
// 现在改成：①负断言——不许把那行 coding-agent 自我介绍恢复；②正断言——prefix 必须带角色标识，
// 否则取到空串也能"通过"负断言。变量守卫保留（真的用了变量才检查），不再强制要求 model。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import yaml from 'js-yaml';

const preset = yaml.load(fs.readFileSync(
  new URL('../dsh/agent-presets/qq-chat-v2/agent.cordis.yml', import.meta.url), 'utf8',
));
const persona = preset.find((row) => row.id === 'persona');
const prefix = persona?.config?.prefix ?? '';

test('reserved2 YAML resolves to the expected persona and template variables', () => {
  assert.equal(persona?.name, '@deepseek-ai/dsh-persona');
  assert.ok(prefix.length > 2000, 'prefix 不应为空或异常短（取到空串会让下面的负断言假通过）');
  assert.ok(!/You are a coding agent/i.test(prefix), 'prefix 不应恢复 coding-agent 自我介绍那一行（11-25 已删）');
  // 变量守卫：只允许 DSH agent loop 实际注册的变量；没用到变量时天然通过，不再强制要求 model。
  const used = [...JSON.stringify(persona.config).matchAll(/\{\{([a-z][a-z0-9_]*)\}\}/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].filter((v) => !['provider', 'model'].includes(v)), []);
  assert.equal(Object.hasOwn(persona.config, 'text'), false);
});

test('local/admin tool restrictions and existing compaction budgets stay intact', () => {
  assert.deepEqual(preset.map((row) => row.id), [
    'persona', 'tool-web', 'tool-ask-user', 'tool-todo', 'qq-tool-restrict', 'compaction',
  ]);
  assert.deepEqual(preset.find((row) => row.id === 'tool-web').config, { search: false, fetch: false });
  assert.equal(preset.find((row) => row.id === 'qq-tool-restrict').name, './qq-tool-restrict.mjs');
  const compaction = preset.find((row) => row.id === 'compaction');
  assert.deepEqual(compaction.isolate, { compaction: true, toolResultPruner: true });
  // 2026-11-24：线上实际预算是 8000/6000/1200（旧断言写的是 50000/45000/2000）。
  // 这不是误改：单次工具结果超过 8000 字符才裁剪，头和尾要能覆盖绝大多数正文。
  // 钉住实际值 + 结构不变量，避免下次调优又整条挂掉。
  const pruner = compaction.config.find((row) => row.id === 'tool-result-pruner').config;
  assert.deepEqual(pruner, { thresholdChars: 8000, headChars: 6000, tailChars: 1200 });
  assert.ok(pruner.headChars < pruner.thresholdChars, 'head 必须小于阈值（否则整段都是头）');
  // 头 + 尾要**小于**阈值，中间那段才是真正被裁掉的（实测 6000+1200 < 8000，裁掉 800 字符）。
  assert.ok(pruner.headChars + pruner.tailChars < pruner.thresholdChars, '头+尾必须小于阈值，中间才有可裁区间');
  for (const text of ['你没有本地工具', '群友没有管理权限', 'API 令牌', '角色由桥接注入']) {
    assert.ok(prefix.includes(text), `missing safety rule: ${text}`);
  }
});

test('snapshots are optional, partial snapshots require reading, and watermarks are not message IDs', () => {
  assert.match(prefix, /可能附带【本次消息快照】/);
  assert.match(prefix, /partial=true[^。]*继续读取/);
  assert.match(prefix, /readThroughSeq 是桥接本地的 seq，不是 QQ messageId/);
  assert.match(prefix, /没有水位[^。]*省略 throughSeq/);
  assert.match(prefix, /首次进入会话、角色变化[^。]*qq_get_prompt/);
});

test('one closing action can acknowledge the read watermark after the full observation', () => {
  assert.match(prefix, /qq_mark_read\(throughSeq=/);
  assert.match(prefix, /qq_set_wake_config\(config=[^)]*throughSeq=/);
  assert.match(prefix, /不需先 mark_read/);
  assert.match(prefix, /qq_wait_for_messages\(timeoutMs=300000\)/);
  assert.match(prefix, /短等待不能代替/);
  assert.match(prefix, /preSleepWaitRemainingMs[^。]*继续等待/);
  assert.match(prefix, /若你参与回复[^。]*重新观察/);
});

test('pre-reply quiet checks, waiting for replies and pre-sleep observation have distinct instructions', () => {
  assert.match(prefix, /先理解并处理当前消息/);
  assert.match(prefix, /【首答前】[^\n]*qq_wait_for_messages\(purpose="reply", quietMs=10000\)/);
  assert.match(prefix, /读取和思考花掉的时间也算，已安静足够就立即返回/);
  assert.match(prefix, /不要再重开一次普通长等待/);
  assert.match(prefix, /预算到但 quiet=false 不等于对方说完/);
  assert.match(prefix, /【等下文】[^\n]*purpose="messages", timeoutMs=60000~120000/);
  assert.match(prefix, /【回复后】[^\n]*qq_wait_for_messages\(purpose="messages"\)/);
  assert.match(prefix, /短静默不算沉睡前观察/);
  assert.match(prefix, /5 分钟观察不是回复的前置条件/);
  assert.match(prefix, /只有准备收尾时[^。]*preSleepWaitRemainingMs/);
});

test('social autonomy and visual, forwarding, sticker and web capabilities remain described', () => {
  for (const text of [
    '【反 AI 味：拒绝有求必应】', '【保持主体性】', '【学习群友策略】',
    '【不要当群管家/主持人】', '普通对话默认 1 条，最多 2 条', '不要用空格断句',
    '不会自动发送到 QQ', 'qq_get_message_images', 'qq_get_forward_msg', 'nestedForwardIds',
    'qq_send_poke', 'qq_list_stickers', 'qq_get_sticker_image', 'qq_send_sticker',
    'qq_collect_sticker', 'qq_sticker_note', 'qq_get_self_image',
    'qq_set_sticker_remark', '只有管理端明确开启后才能用',
    'qq_list_voices', 'qq_send_voice', 'verified=true 才算真的发出',
    '【发语音（已开启）】', '不要假装发过',
    'mcp__web-search-safe__web_search', 'mcp__web-search-safe__web_fetch',
    // 调酒知识库（离线 RAG）：能力名 + “查得到就照配方说、查不到别编” + “不必每次都查”
    '【调酒知识库】', 'mcp__cocktail-rag__cocktail_search', 'cocktail_by_ingredient',
    '别自己编配方和比例', '不必每次都查',
  ]) assert.ok(prefix.includes(text), `missing capability or voice rule: ${text}`);
});

test('autonomy limits and the observation escape hatch stay described', () => {
  // These rules were previously unguarded: deleting any of them left every test green.
  for (const text of [
    // 沉睡前观察唯一的逃生口：明确结束语可以跳过 5 分钟等待。
    '除非对方明确“不聊了/晚安/下了/拜拜”等结束语',
    // [SILENT] 是桥接的退出标记，误用会静默吞掉回复。
    '不要用 [SILENT]',
    // 记忆面
    '【记忆卫生】', 'qq_memory_append', 'qq_memory_query', 'qq_memory_remove', 'qq_memory_clear',
    // 黑话面
    'qq_slang_query', 'qq_slang_submit', '不重复提交',
    // 频率上限（2026-11-24：线上文案是「普通闲聊大约每 10 轮以内最多 1 张」，
    // 旧断言找的是更早版本的「约 3~5 轮一张」，早就不存在了）
    '每 10 轮以内最多 1 张', '别刷屏', '每条只能一张，不能附带文字', '不要频繁拍',
    // 会话令牌是硬前置，漏传会被拒绝。
    '作为 token 参数传入',
    // 指定成员唤醒
    'triggers.speakerIds', '不凭记忆乱填',
  ]) assert.ok(prefix.includes(text), `missing rule: ${text}`);
});

console.log(`reserved2 persona prefix: ${prefix.length} characters (not a model-token estimate)`);
