import { NodeApiClient } from './src/dsh-client.js'
const api = new NodeApiClient('http://127.0.0.1:6733', 8000, {})
const r = await api.sessions.list({})
for (const s of r?.result?.value?.items ?? []) {
  if ((s.cwd ?? '').toLowerCase().includes('default-workspace')) console.log((s.projections?.values?.title ?? '').padEnd(34), s.sessionId.slice(8, 16))
}
