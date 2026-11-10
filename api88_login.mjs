// 登录 88api 后台，拉取用量与账单（只用于对账，不落盘）
import fs from 'node:fs';

const BASE = 'https://88api.ai';
const USER = '2372525666@qq.com';
const PASS = '123456jqka';

async function j(method, path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  const txt = await r.text();
  let data = null;
  try { data = JSON.parse(txt); } catch {}
  return { status: r.status, data, txt, setCookie: r.headers.get('set-cookie') || '' };
}

const login = await j('POST', '/api/user/login', { username: USER, password: PASS });
console.log('login status', login.status, 'msg', login.data?.message || login.data?.msg || '');
console.log('has data', Boolean(login.data?.data), 'set-cookie?', Boolean(login.setCookie));
const token = login.data?.data?.access_token || login.data?.data?.token || '';
const cookie = (login.setCookie || '').split(';')[0];
console.log('token len', token.length, 'cookie len', cookie.length);

const headers = { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(cookie ? { cookie } : {}), 'new-api-user': String(login.data?.data?.id || '') };
for (const path of ['/api/user/self', '/api/user/dashboard', '/api/log/self?p=1&page_size=10&type=2']) {
  const r = await j('GET', path, null, headers);
  console.log('---', path, r.status);
  console.log((r.txt || '').slice(0, 600));
}
