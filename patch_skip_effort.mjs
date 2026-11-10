// 让 ymb 线路跳过 thinking 档位：避免每次新建会话都先失败一次（约 30~90 秒）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;

const oldEffort = "    const effort = route.effort || REASONING_EFFORT_DEFAULT;";
const newEffort = "    const skipEffort = cfg.dsh?.skipReasoningEffort === true;\n    const effort = route.effort || (skipEffort ? '' : REASONING_EFFORT_DEFAULT);";
if (t.includes(oldEffort)) { t = t.replace(oldEffort, newEffort); console.log('effort default patched'); } else console.log('MISS effort');

const oldArgs = "        if (!reasoningEffortUnsupported) args.reasoningEffort = effort;";
const newArgs = "        if (!reasoningEffortUnsupported && effort) args.reasoningEffort = effort;";
if (t.includes(oldArgs)) { t = t.replace(oldArgs, newArgs); console.log('args patched'); } else console.log('MISS args');

// 启动时如果 skip，就不做合法值规范化（避免把空值回退成 max）
const oldNorm = "  try {\n    cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);\n  } catch (error) {";
const newNorm = "  try {\n    if (cfg.dsh.skipReasoningEffort === true) { cfg.dsh.reasoningEffort = ''; }\n    else cfg.dsh.reasoningEffort = normalizeReasoningEffort(cfg.dsh.reasoningEffort ?? REASONING_EFFORT_DEFAULT);\n  } catch (error) {";
if (t.includes(oldNorm)) { t = t.replace(oldNorm, newNorm); console.log('normalize patched'); } else console.log('MISS normalize');

if (t !== before) {
  fs.writeFileSync(p + '.bak_skipeffort', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
  console.log('bridge written');
}

const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.dsh.skipReasoningEffort = true;
cfg.dsh.reasoningEffort = '';
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config skipReasoningEffort=true');
