import { NodeApiClient } from 'file:///C:/qq-bridge/src/dsh-client.js'

const url = 'http://127.0.0.1:6792'
const api = new NodeApiClient(url, undefined, {
  token: '',
  header: 'authorization',
  prefix: 'Bearer',
  allowRemote: false
})
try {
  const r = await api.callUnary('session.list', {})
  console.log('OK', JSON.stringify(r).slice(0, 400))
} catch (e) {
  console.log('ERR1', e?.message || e)
  try {
    const r2 = await api.callUnary('session/list', {})
    console.log('OK2', JSON.stringify(r2).slice(0, 400))
  } catch (e2) {
    console.log('ERR2', e2?.message || e2)
  }
}
