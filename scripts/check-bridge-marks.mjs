// 检查一个 bridge.js 是否还带着线上 watchdog 要求的补丁标记。
//
// 线上 `C:\qq-bridge\watchdog.mjs` 每 5 分钟扫一次 `C:\qq-bridge\src\bridge.js`：
// 下面 7 个标记缺任意一个，它就用 `C:\qq-bridge\src\bridge.golden.js` 覆盖并重启，
// 新版文件会整份回滚。其中 `[[AGENT]]` 是快速通道的 agent 提示行
// （`fastReplyV2()` 的 userPrompt 里「需要资料/工具/长期记忆时只输出 [[AGENT]]」）。
// 只保留 `/\[\[AGENT\]\]/` 检测正则时裸标记并不在文件里，watchdog 同样判缺失，
// 而且快速通道的升级路径永远触发不了。
//
// 用法：
//   node scripts/check-bridge-marks.mjs <bridge.js> [更多文件...]
// 退出码：0 = 全部标记命中；1 = 有缺失；2 = 用法/读取错误。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 必须与线上 watchdog.mjs 的 MARKS 保持一致；改这里之前先改服务器上的 watchdog。
export const WATCHDOG_MARKS = [
  'fastReplyV2',
  '[[AGENT]]',
  '切回快速通道待命',
  '【回合纪律】',
  'AFFECTION_STAGES',
  'startContextSlimV2',
  '你们最近聊到',
]

export const AGENT_MARK = '[[AGENT]]'

/** 返回 text 里缺少的 watchdog 标记（顺序同 WATCHDOG_MARKS）。 */
export function missingBridgeMarks(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string')
  return WATCHDOG_MARKS.filter((mark) => !text.includes(mark))
}

/** 给缺失标记一句人话解释；agent 提示行单独点名。 */
export function explainMissing(mark) {
  if (mark === AGENT_MARK) {
    return '缺少 agent 提示行：快速通道 userPrompt 里必须保留「只输出 [[AGENT]]」这一行；'
      + '只写 /\\[\\[AGENT\\]\\]/ 检测正则不算（裸标记不在文件里）。'
      + '线上 watchdog 会把新版 bridge.js 回滚到 bridge.golden.js。'
  }
  return '缺少 watchdog 补丁标记，线上 watchdog 会把新版 bridge.js 回滚到 bridge.golden.js。'
}

function checkFile(file) {
  const text = fs.readFileSync(file, 'utf8')
  const missing = missingBridgeMarks(text)
  console.log(`检查 ${file}`)
  if (!missing.length) {
    console.log(`  OK：${WATCHDOG_MARKS.length} 个 watchdog 标记齐全（含 agent 提示行 [[AGENT]]）`)
    return true
  }
  console.log(`  缺少 ${missing.length} 个标记：`)
  for (const mark of missing) console.log(`  - ${JSON.stringify(mark)}：${explainMissing(mark)}`)
  return false
}

function main(argv) {
  const files = argv.filter((arg) => arg && !arg.startsWith('-'))
  if (!files.length) {
    console.error('用法：node scripts/check-bridge-marks.mjs <bridge.js> [更多文件...]')
    console.error('检查新版 bridge.js 是否保留 watchdog 标记；缺任一会被线上 watchdog 回滚。')
    return 2
  }
  let ok = true
  for (const file of files) {
    try {
      if (!checkFile(file)) ok = false
    } catch (error) {
      ok = false
      console.error(`读取失败 ${file}: ${error?.message ?? error}`)
    }
  }
  return ok ? 0 : 1
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) process.exitCode = main(process.argv.slice(2))
