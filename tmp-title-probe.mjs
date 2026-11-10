import { NodeApiClient } from './src/dsh-client.js'

const ports = process.argv.slice(2).map(Number).filter(Boolean)
console.log('candidate ports:', ports.join(', '))
for (const port of ports) {
  const base = `http://127.0.0.1:${port}`
  try {
    const api = new NodeApiClient(base, 8000, {})
    const list = await api.sessions.list({})
    const sessions = Array.isArray(list) ? list : (list?.sessions ?? list?.items ?? [])
    console.log(`port ${port}: OK, sessions=${sessions.length}`)
    if (sessions.length) {
      const s = sessions[0]
      console.log('  keys:', Object.keys(s).join(', '))
      console.log('  sample:', JSON.stringify({ id: s.id ?? s.sessionId, title: s.title, cwd: s.cwd, updatedAt: s.updatedAt }).slice(0, 300))
    }
    break
  } catch (e) {
    console.log(`port ${port}: ${e?.message ?? e}`)
  }
}
