// 把 roles/<角色>.md 导出一份「纯文本版人格卡」，用于发给管理员/存档。
// 用法：
//   node scripts/export-role-card-txt.mjs            # 默认导出 羽毛笔
//   node scripts/export-role-card-txt.mjs 大肥鱼     # 导出别的角色
//
// 输出到 exports/<角色>-人设卡-<日期>.txt（UTF-8，去 Markdown 标记，保留全部内容与小节编号）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const roleName = process.argv[2] || '羽毛笔'
const src = path.join(ROOT, 'roles', `${roleName}.md`)
const outDir = path.join(ROOT, 'exports')
fs.mkdirSync(outDir, { recursive: true })

const now = new Date()
const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
const out = path.join(outDir, `${roleName}-人设卡-${stamp}.txt`)

const text = fs.readFileSync(src, 'utf8').replace(/\r\n?/g, '\n')
const lines = []
lines.push('========================================')
lines.push(`  ${roleName} · 完整人格卡`)
lines.push(`  导出时间：${stamp}`)
lines.push(`  来源：roles/${roleName}.md（共 ${text.replace(/\n/g, '').length} 字）`)
lines.push('========================================')
lines.push('')

for (const raw of text.split('\n')) {
  const line = raw.replace(/\*\*/g, '').replace(/`/g, '')
  const h1 = /^#\s+(.*)$/.exec(line)
  const h2 = /^##\s+(.*)$/.exec(line)
  const h3 = /^###\s+(.*)$/.exec(line)
  if (h1) { lines.push(''); lines.push('■ ' + h1[1]); lines.push('-'.repeat(Math.min(30, (h1[1].length + 2) * 2))); continue }
  if (h2) { lines.push(''); lines.push('【' + h2[1] + '】'); continue }
  if (h3) { lines.push(''); lines.push('  ' + h3[1]); continue }
  lines.push(line)
}

fs.writeFileSync(out, lines.join('\n'), 'utf8')
console.log(`wrote ${out}  ${fs.statSync(out).size} bytes`)
