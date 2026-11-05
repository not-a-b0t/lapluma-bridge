// 服务器部署材料的一致性回归（结构级，不启动桥接、不需要 systemd）。
//
// 为什么需要：部署文档 / systemd 单元 / 环境变量 / 代码里的路径解析是四份会各自漂移的东西。
// 代码里改用环境变量、单元文件却还写死路径，或者文档没跟上，都只会在真正上线时暴露。
// 这里把「四者必须同时出现」的最小契约钉住。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let failures = 0;
function ok(cond, name, detail = '') {
  if (cond) console.log(`  ✅ ${name}`);
  else { failures += 1; console.error(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
}

const service = read('deploy/qq-bridge.service');
const envExample = read('deploy/qq-bridge.env.example');
const doc = read('docs/guides/SERVER_DEPLOY.md');
const bridge = read('src/bridge.js');
const pkg = JSON.parse(read('package.json'));

console.log('## systemd 单元');
ok(service.includes('ExecStart=/usr/bin/node src/bridge.js'), '用 node 直接跑 src/bridge.js（不经过 start.bat）');
ok(service.includes('WorkingDirectory=/opt/qq-bridge'), '固定工作目录为部署目录');
ok(service.includes('EnvironmentFile=/etc/qq-bridge/env'), '从 /etc/qq-bridge/env 读取部署环境变量');
ok(service.includes('Restart=always'), '崩溃自动拉起（替代 start.bat 的循环）');
ok(service.includes('KillSignal=SIGTERM'), '用 SIGTERM 让桥接保存状态并释放锁');
ok(service.includes('StateDirectory=qq-bridge'), '运行数据由 systemd 托管在 /var/lib/qq-bridge');

console.log('## 环境变量与代码路径');
ok(envExample.includes('QQ_BRIDGE_CONFIG='), '环境变量模板包含 QQ_BRIDGE_CONFIG');
ok(envExample.includes('QQ_BRIDGE_STATE_DIR='), '环境变量模板包含 QQ_BRIDGE_STATE_DIR');
ok(/resolveConfigPath\(ROOT, process\.env\)/.test(bridge), 'bridge.js 通过 resolveConfigPath 解析配置文件');
ok(/resolveStateDir\(ROOT, process\.env\)/.test(bridge), 'bridge.js 通过 resolveStateDir 解析数据目录');
ok(!/path\.join\(ROOT, 'config\.json'\)/.test(bridge), 'bridge.js 不再绕过环境变量直接拼仓库内 config.json');

console.log('## 文档与脚本入口');
ok(doc.includes('QQ_BRIDGE_CONFIG') && doc.includes('QQ_BRIDGE_STATE_DIR'), '部署文档记录了这两个环境变量');
ok(doc.includes('preflight-server.mjs'), '部署文档要求上线前自检');
ok(doc.includes('check-bridge-marks.mjs'), '部署文档提示旧 Windows 线上目录的 watchdog 约束');
ok(fs.existsSync(path.join(ROOT, 'scripts/preflight-server.mjs')), '自检脚本存在');
ok(pkg.scripts?.['preflight:server'] === 'node scripts/preflight-server.mjs', 'package.json 暴露 preflight:server');
ok(pkg.scripts?.['test:config'] === 'node scripts/test-bridge-config.mjs', 'package.json 暴露 test:config');

console.log(failures ? `\n服务器部署材料回归失败：${failures} 项` : '\n服务器部署材料回归全部通过');
process.exitCode = failures ? 1 : 0;
