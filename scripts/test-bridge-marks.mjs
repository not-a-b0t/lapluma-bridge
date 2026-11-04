// 回归：新版 bridge.js 必须保留线上 watchdog 的补丁标记（尤其 agent 提示行 [[AGENT]]），
// 否则 watchdog 会用 bridge.golden.js 整份回滚。这里验证检查脚本能识别这种缺失。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  WATCHDOG_MARKS, AGENT_MARK, missingBridgeMarks, explainMissing,
} from './check-bridge-marks.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const script = path.join(root, 'scripts', 'check-bridge-marks.mjs')

// 一份「新版 bridge 文件」应包含的最小骨架：7 个标记都在，[[AGENT]] 是裸标记。
const full = [
  'async function fastReplyV2() { /* ... */ }',
  "const prompt = '需要资料/工具/长期记忆时，只输出 [[AGENT]]。'",
  "log('切回快速通道待命')",
  "lines.push('【回合纪律】')",
  'const AFFECTION_STAGES = []',
  'startContextSlimV2()',
  "'你们最近聊到：' + topics.join('；')",
].join('\n')

assert.equal(WATCHDOG_MARKS.length, 7, 'watchdog 标记数量应与线上一致')
assert.ok(WATCHDOG_MARKS.includes(AGENT_MARK), '标记清单必须包含 agent 提示行')
assert.deepEqual(missingBridgeMarks(full), [], '完整文件不应缺标记')

// 2026-11-04 22:38 上线的那版：只留下检测正则，裸标记 [[AGENT]] 消失。
const regexOnly = full.replace(
  "const prompt = '需要资料/工具/长期记忆时，只输出 [[AGENT]]。'",
  'if (/\\[\\[AGENT\\]\\]/.test(out)) return false',
)
assert.ok(!regexOnly.includes(AGENT_MARK), '检测正则里的转义写法不应包含裸标记')
assert.deepEqual(missingBridgeMarks(regexOnly), [AGENT_MARK], '只剩检测正则时应判定缺少 agent 提示行')
assert.match(explainMissing(AGENT_MARK), /agent 提示行/)
assert.match(explainMissing(AGENT_MARK), /回滚/)

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-bridge-marks-'))
try {
  const okFile = path.join(temp, 'bridge.ok.js')
  fs.writeFileSync(okFile, full, 'utf8')
  const okRun = spawnSync(process.execPath, [script, okFile], { encoding: 'utf8' })
  assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout)
  assert.match(okRun.stdout, /OK/)

  const badFile = path.join(temp, 'bridge.bad.js')
  fs.writeFileSync(badFile, regexOnly, 'utf8')
  const badRun = spawnSync(process.execPath, [script, badFile], { encoding: 'utf8' })
  assert.equal(badRun.status, 1, '缺 agent 提示行应以退出码 1 失败')
  assert.match(badRun.stdout, /\[\[AGENT\]\]/, '输出要指出缺的是 [[AGENT]]')
  assert.match(badRun.stdout, /agent 提示行/, '输出要点名 agent 提示行')

  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.equal(usage.status, 2, '无参数应打印用法并退出 2')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}

console.log('bridge marks check ok')
