// 配置层（src/bridge-config.js）的离线回归。
//
// 覆盖的是**部署时最容易读错**的几件事：
//   · config.json / state 目录的环境变量覆盖（服务器版把可变数据放到仓库外）；
//   · 原子回写与 JSON 容错（BOM、顶层非对象、写坏半个文件）；
//   · 默认值与旧配置兼容（思考强度非法值回退、旧唤醒别名剔除、人格注入上限收敛）。
// 不读真实 config.json、不联网、不启动桥接。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROLE_INJECT_MAX_CHARS_DEFAULT,
  REASONING_EFFORT_DEFAULT,
  MODE_INPUT_ALIASES,
  VALID_MODES,
  normalizeModeInput,
  settingFromDshNamespace,
  resolveConfigPath,
  resolveStateDir,
  readJsonSafe,
  readConfigObject,
  atomicWriteJson,
  atomicWriteText,
  applyRoleInjectLimit,
  normalizeReasoningEffort,
  normalizeOwnerQQ,
  normalizeIdList,
  stripLegacyWakeKeywords,
  loadConfig,
} from '../src/bridge-config.js';

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  ❌ ${name}\n     ${error?.stack ?? error}`);
  }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-bridge-config-'));
const write = (rel, value) => {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return file;
};

console.log('## 部署路径解析（默认 = 仓库根，环境变量可覆盖）');
check('默认 config.json / state/ 仍在仓库根下', () => {
  assert.equal(resolveConfigPath(ROOT, {}), path.join(ROOT, 'config.json'));
  assert.equal(resolveStateDir(ROOT, {}), path.join(ROOT, 'state'));
});
check('QQ_BRIDGE_CONFIG 支持相对/绝对路径', () => {
  assert.equal(resolveConfigPath(ROOT, { QQ_BRIDGE_CONFIG: 'secrets/bridge.json' }), path.join(ROOT, 'secrets', 'bridge.json'));
  const abs = path.join(os.tmpdir(), 'elsewhere', 'config.json');
  assert.equal(resolveConfigPath(ROOT, { QQ_BRIDGE_CONFIG: abs }), abs);
});
check('QQ_BRIDGE_STATE_DIR 支持相对/绝对路径', () => {
  assert.equal(resolveStateDir(ROOT, { QQ_BRIDGE_STATE_DIR: '/var/lib/qq-bridge' }), path.resolve(ROOT, '/var/lib/qq-bridge'));
  assert.equal(resolveStateDir(ROOT, { QQ_BRIDGE_STATE_DIR: 'var/state' }), path.join(ROOT, 'var', 'state'));
});
check('空白环境变量视为未设置（不产生空路径）', () => {
  assert.equal(resolveConfigPath(ROOT, { QQ_BRIDGE_CONFIG: '   ' }), path.join(ROOT, 'config.json'));
  assert.equal(resolveStateDir(ROOT, { QQ_BRIDGE_STATE_DIR: '' }), path.join(ROOT, 'state'));
});

console.log('## JSON 读取与原子回写');
check('readJsonSafe 容忍 UTF-8 BOM', () => {
  const file = write('bom.json', '\uFEFF{"a":1}');
  assert.deepEqual(readJsonSafe(file, null), { a: 1 });
});
check('readJsonSafe 缺失时返回 fallback；required 时抛错', () => {
  assert.equal(readJsonSafe(path.join(ROOT, 'nope.json'), 'fallback'), 'fallback');
  assert.throws(() => readJsonSafe(path.join(ROOT, 'nope.json'), null, true), /配置/);
});
check('readConfigObject 拒绝 null / 数组 / 非对象（避免回写时覆盖整份配置）', () => {
  for (const [name, value] of [['null.json', 'null'], ['array.json', '[]'], ['string.json', '"x"']]) {
    const file = write(name, value);
    assert.throws(() => readConfigObject(file), /顶层不是对象/);
  }
});
check('atomicWriteJson 写入的是完整 JSON，且不残留临时文件', () => {
  const file = path.join(ROOT, 'state', 'ok.json');
  atomicWriteJson(file, { hello: '世界' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { hello: '世界' });
  const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});
check('atomicWriteText 写入文本（控制台令牌等）', () => {
  const file = path.join(ROOT, 'state', 'token');
  atomicWriteText(file, 'abc123');
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc123');
});

console.log('## 输入归一（旧拼写兼容 + fail-closed）');
check('simulation 归一为内部 reserved2，未知值返回 null', () => {
  assert.equal(normalizeModeInput('simulation'), 'reserved2');
  assert.equal(normalizeModeInput(' closed-agent '), 'closed-agent');
  assert.equal(normalizeModeInput('nope'), null);
  assert.equal(normalizeModeInput(undefined), null);
  assert.deepEqual([...VALID_MODES].sort(), [...new Set(Object.values(MODE_INPUT_ALIASES))].sort());
});
check('settingFromDshNamespace：user 层优先、value 回退', () => {
  assert.equal(settingFromDshNamespace({ value: { mode: 'reserved2' }, user: { mode: 'chat' } }, 'mode'), 'chat');
  assert.equal(settingFromDshNamespace({ value: { mode: 'reserved2' }, user: {} }, 'mode'), 'reserved2');
  assert.equal(settingFromDshNamespace(undefined, 'mode'), undefined);
});
check('ownerQQ 只接受正整数 QQ 号', () => {
  assert.equal(normalizeOwnerQQ(''), null);
  assert.equal(normalizeOwnerQQ(null), null);
  assert.equal(normalizeOwnerQQ('10001'), 10001);
  assert.throws(() => normalizeOwnerQQ('abc'), /ownerQQ/);
  assert.throws(() => normalizeOwnerQQ(0), /ownerQQ/);
});
check('白名单只保留数字 id（fail-closed）', () => {
  assert.deepEqual(normalizeIdList(['123', 456, 'x', ' 789 ']), ['123', '456', '789']);
  assert.deepEqual(normalizeIdList('not-array'), []);
});
check('旧 DeepSeek 别名不再作为唤醒词', () => {
  assert.deepEqual(stripLegacyWakeKeywords(['羽毛笔', 'deepseek', 'AI', '在吗']), ['羽毛笔', '在吗']);
});
check('人格注入上限收敛到 1000~20000', () => {
  assert.equal(applyRoleInjectLimit(undefined), ROLE_INJECT_MAX_CHARS_DEFAULT);
  assert.equal(applyRoleInjectLimit(1), 1000);
  assert.equal(applyRoleInjectLimit(999999), 20000);
  assert.equal(applyRoleInjectLimit(6000), 6000);
});
check('非法思考强度抛错，合法值保持', () => {
  assert.equal(normalizeReasoningEffort('HIGH'), 'high');
  assert.throws(() => normalizeReasoningEffort('off'), /思考强度/);
});

console.log('## loadConfig 默认值与兼容');
check('最小配置也能得到完整默认值', () => {
  const file = write('config-min.json', { dsh: { authToken: '' } });
  const warnings = [];
  const cfg = loadConfig({ configFile: file, log: (m) => warnings.push(m) });
  assert.equal(cfg.dsh.model, 'deepseek-flash');
  assert.equal(cfg.dsh.reasoningEffort, REASONING_EFFORT_DEFAULT);
  assert.equal(cfg.consolePort, 3100);
  assert.equal(cfg.allowAllWhenEmpty, false);
  assert.deepEqual(cfg.allow, { private: [], groups: [] });
  assert.equal(cfg.socialV2.tools.sendVoice, false);
  assert.equal(cfg.socialV2.voice.enabled, false);
  assert.equal(cfg.socialV2.voice.allowAbsolutePath, false);
  assert.equal(cfg.socialV2.initialPromptMaxChars, 2000);
  assert.equal(cfg.role.maxInjectChars, ROLE_INJECT_MAX_CHARS_DEFAULT);
  assert.deepEqual(warnings, []);
});
check('旧配置里的非法思考强度回退为 max 并告警', () => {
  const file = write('config-bad-effort.json', { dsh: { reasoningEffort: 'off' } });
  const warnings = [];
  const cfg = loadConfig({ configFile: file, log: (m) => warnings.push(m) });
  assert.equal(cfg.dsh.reasoningEffort, 'max');
  assert.ok(warnings.some((w) => w.includes('reasoningEffort')), '应打出回退告警');
});
check('用户配置覆盖默认值（白名单/端口/语音开关）', () => {
  const file = write('config-override.json', {
    consolePort: 4100,
    allow: { groups: [456, '789'] },
    socialV2: { voice: { enabled: true, maxPerHour: 3 } },
  });
  const cfg = loadConfig({ configFile: file });
  assert.equal(cfg.consolePort, 4100);
  assert.deepEqual(cfg.allow.groups, ['456', '789']);
  assert.equal(cfg.socialV2.voice.enabled, true);
  assert.equal(cfg.socialV2.voice.maxPerHour, 3);
  // 深度合并：没有覆盖的子项仍保留默认值
  assert.equal(cfg.socialV2.voice.maxPerMinute, 2);
});
check('缺 configFile 时显式报错（部署路径配错不能静默起空配置）', () => {
  assert.throws(() => loadConfig({}), /configFile/);
});

try {
  fs.rmSync(ROOT, { recursive: true, force: true });
} catch {}

console.log(failures ? `\n配置层回归失败：${failures} 项` : '\n配置层回归全部通过');
process.exitCode = failures ? 1 : 0;
