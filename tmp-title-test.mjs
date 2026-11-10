import { NodeApiClient } from './src/dsh-client.js'
const api = new NodeApiClient('http://127.0.0.1:6733', 8000, {})
const sid = 'session-d72c93fb-160d-48df-b198-569e62314e82'
const before = (await api.sessions.list({}))?.result?.value?.items?.find((s) => s.sessionId === sid)?.projections?.values?.title
console.log('before:', before)
await api.sessions.rename({ sessionId: sid, title: 'ZZZ临时改坏' })
console.log('renamed to ZZZ临时改坏')
await new Promise((r) => setTimeout(r, 22000))
const after = (await api.sessions.list({}))?.result?.value?.items?.find((s) => s.sessionId === sid)?.projections?.values?.title
console.log('after 22s:', after)
