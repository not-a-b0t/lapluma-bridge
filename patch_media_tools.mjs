// 给 config.json 打开「语音转写 / 视频抽帧」两个按需工具，并写入 ASR 服务地址。
// 幂等：重复跑只补缺失字段，不动其它配置。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const file = path.join(ROOT, 'config.json')
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))

cfg.socialV2 ??= {}
cfg.socialV2.tools ??= {}
cfg.socialV2.tools.transcribeVoice = true
cfg.socialV2.tools.videoFrames = true

cfg.socialV2.media ??= {}
const media = cfg.socialV2.media
media.asrUrl = media.asrUrl || 'http://127.0.0.1:19881/asr'
media.asrToken = media.asrToken || 'feather-asr-2026'
media.maxAudioBytes = media.maxAudioBytes || 20 * 1024 * 1024
media.maxVideoBytes = media.maxVideoBytes || 60 * 1024 * 1024

fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
console.log('patched:', file)
console.log('  transcribeVoice =', cfg.socialV2.tools.transcribeVoice)
console.log('  videoFrames     =', cfg.socialV2.tools.videoFrames)
console.log('  asrUrl          =', media.asrUrl)
