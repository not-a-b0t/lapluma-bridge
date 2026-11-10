// 接入漫画下载插件：/jm <本子号> 直接执行，不经过 AI（零 token）
import fs from 'node:fs';

const p = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(p, 'utf8');
const before = t;
const done = [];

// 1) 处理函数
if (!t.includes('async function handleJmCommandBridge')) {
  const fn = `
  // ── /jm 漫画下载：桥接直接调插件，不唤醒 AI ────────────────────────────
  async function handleJmCommandBridge(key, id) {
    try {
      const mod = await import('../plugins/comic-downloader/adapters/onebot.mjs').catch(() => null);
      if (!mod?.handleJmCommand) { log('[jm] 插件未安装或导入失败'); return; }
      const onebot = (action, params) => onebotHttpAction(action, params, { timeoutMs: 60000 });
      const r = await mod.handleJmCommand({ text: '/jm ' + id, key, onebot });
      log('[jm] ' + key + ' id=' + id + ' handled=' + Boolean(r?.handled));
    } catch (e) {
      log('[jm] 处理失败：' + (e?.message ?? e));
      try { await sendToQQ(key, '漫画下载出错了：' + (e?.message ?? e)); } catch {}
    }
  }
  function jmAllowed(key) {
    const kind = String(key).split(':')[0];
    const id = Number(String(key).split(':')[1]);
    const ownerQQ = Number(cfg.ownerQQ);
    const allowPrivate = (cfg.allow?.private ?? []).map(Number);
    const allowGroups = (cfg.allow?.groups ?? []).map(Number);
    return kind === 'private' ? (id === ownerQQ || allowPrivate.includes(id)) : allowGroups.includes(id);
  }
`;
  const a = '  // 二代仿真模式（reserved2）：唤醒调度';
  if (t.includes(a)) { t = t.replace(a, fn + '\n' + a); done.push('handler'); } else console.log('MISS handler anchor');
}

// 2) 入口拦截（放在 appendSocialV2Message 之前）
const re = /(\s*\/\/ 二代仿真模式（reserved2）：唤醒调度\r?\n)/;
if (re.test(t) && !t.includes('jmCommandMatch')) {
  t = t.replace(re, (m, head) => head + `      // /jm 指令：交给漫画下载插件，不唤醒 AI
      {
        const jmText = String(plainContent || '').trim();
        const jmCommandMatch = /^[\\/／]jm(?:\\s+(\\d{1,10}))?$/i.exec(jmText);
        if (jmCommandMatch && jmAllowed(key)) {
          void handleJmCommandBridge(key, jmCommandMatch[1] || '');
          return;
        }
      }
`);
  done.push('intercept');
} else console.log('MISS intercept or present');

if (t !== before) {
  fs.writeFileSync(p + '.bak_jm', before, 'utf8');
  fs.writeFileSync(p, t, 'utf8');
}
console.log('applied:', done.join(', ') || '(none)');
