// 把 3 个群的路由切回小米（恢复原状）
import fs from 'node:fs';

const p = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
cfg.dsh.modelRoutes = cfg.dsh.modelRoutes || {};
for (const k of ['group:745535667', 'group:962213854', 'group:902718586']) {
  cfg.dsh.modelRoutes[k] = { provider: 'xiaomi', model: 'mimo-v2.6-flash' };
}
fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
console.log('routes:', JSON.stringify(cfg.dsh.modelRoutes));
