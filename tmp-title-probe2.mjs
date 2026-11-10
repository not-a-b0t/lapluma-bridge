import { NodeApiClient } from './src/dsh-client.js'
const api = new NodeApiClient('http://127.0.0.1:6733', 8000, {})
const raw = await api.sessions.list({})
console.log(JSON.stringify(raw).slice(0, 1200))
