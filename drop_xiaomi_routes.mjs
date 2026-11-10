// 把 3 个被路由到小米 mimo 的群改回默认 ymb 线路（小米单次调用 12s，太慢）
import fs from 'node:fs';

const p = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
const routes = cfg.dsh.modelRoutes || {};
const dropped = [];
for (const k of ['group:745535667', 'group:962213854', 'group:902718586']) {
  if (routes[k]) { delete routes[k]; dropped.push(k); }
}
cfg.dsh.modelRoutes = routes;
fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
console.log('dropped xiaomi routes:', dropped.join(', ') || '(none)');
console.log('remaining routes:', JSON.stringify(routes));
