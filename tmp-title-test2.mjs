import { NodeApiClient } from './src/dsh-client.js'
const api = new NodeApiClient('http://127.0.0.1:6733', 8000, {})
const sid = 'session-d72c93fb-160d-48df-b198-569e62314e82'
const get = async () => (await api.sessions.list({}))?.result?.value?.items?.find((s) => s.sessionId === sid)?.projections?.values?.title
console.log('now:', await get())
await api.sessions.rename({ sessionId: sid, title: 'ZZZ临时改坏2' })
console.log('forced: ZZZ临时改坏2')
await new Promise((r) => setTimeout(r, 20000))
console.log('after 20s:', await get())
