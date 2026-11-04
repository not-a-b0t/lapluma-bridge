// 从 roles/羽毛笔.md（唯一人设来源）生成快速通道用的紧凑人设 fast-persona.md。
//
// 为什么需要它：快速通道不走 DSH agent，是一次直连 ymb 的短回复（~90 token），
// 以前用的是手工复制的一份 persona 快照 —— 人设卡改了它不会跟着变，语气就慢慢漂了。
// 现在统一由本脚本生成，改完卡跑一次即可。
//
// 用法：node scripts/build-fast-persona.mjs [角色名]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const roleName = process.argv[2] || '羽毛笔'
const roleFile = path.join(ROOT, 'roles', `${roleName}.md`)
const outFile = path.join(ROOT, 'fast-persona.md')

// 只取和「当场说话」有关的几节；示例/亲密关系/语音这些快速通道用不上。
const KEEP = ['你是谁', '性格内核', '说话方式', '禁止', '关系阶段', '你对自己']

const text = fs.readFileSync(roleFile, 'utf8').replace(/\r\n?/g, '\n')
const sections = []
for (const chunk of text.split(/\n(?=## )/)) {
  const m = /^##\s+(.+?)\s*$/.exec(chunk.split('\n')[0] || '')
  if (!m) { sections.push(chunk); continue }
  const title = m[1]
  if (KEEP.some((k) => title.includes(k))) sections.push(chunk)
}

const body = sections.join('\n').trim()
const header = [
  `# ${roleName} · 快速通道人设（由 roles/${roleName}.md 自动生成，别手改）`,
  '',
  '> 这条通道没有工具、没有历史上下文：你只看到最近几条消息，然后回一两句。',
  '> 语气、用词、长度全部以下面的角色设定为准；不要因为看不到上下文就说自己记不清。',
  '> 被问到自己（名字、长相、身体、习惯、喜好）就像人一样直接答，别用「不记得了」「我说不上来」；具体剧情/年表/数字不确定才说记不清。',
  ''
].join('\n')

// 快速通道专用补充：只影响这条通道，不改人设卡本身。
const EXTRA = `
【这条通道的补充】拒绝别直说「不接」，用「别这么说」「谈谈别的吧」搪塞过去；同一条消息别答第二遍；不说「认/不认」「接/不接」这种话。
`

const out = header + body + EXTRA
fs.writeFileSync(outFile, out, 'utf8')
console.log(`wrote ${outFile}  ${body.length} chars (sections: ${sections.length})`)
