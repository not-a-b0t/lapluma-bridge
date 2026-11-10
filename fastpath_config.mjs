// 快速通道补两件事：回完把未读标读（避免 agent 再回一遍）+ 写入配置
import fs from 'node:fs';

const bridge = 'C:/qq-bridge/src/bridge.js';
let t = fs.readFileSync(bridge, 'utf8');
const before = t;

const old = "    st.lastAiReplyAt = Date.now();\n    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;";
const neu = "    st.lastAiReplyAt = Date.now();\n    // 快速通道已经回过这批消息了：标读并清空未读，避免下一轮 agent 再回一遍\n    st.lastReadThroughSeq = st.lastUnreadSeq || st.lastReadThroughSeq || 0;\n    st.unread = [];\n    const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;";
if (t.includes(old)) { t = t.replace(old, neu); console.log('mark-read added'); } else console.log('MISS mark-read anchor');
if (t !== before) fs.writeFileSync(bridge, t, 'utf8');

const cf = 'C:/qq-bridge/config.json';
const cfg = JSON.parse(fs.readFileSync(cf, 'utf8'));
cfg.socialV2.fastReply = {
  enabled: true,
  provider: 'ymb',
  model: 'deepseek-v4.1-flash',
  baseUrl: 'https://88api.ai/v1',
  maxChars: 200,
  maxTokens: 180
};
fs.writeFileSync(cf, JSON.stringify(cfg, null, 2), 'utf8');
console.log('config fastReply:', JSON.stringify(cfg.socialV2.fastReply));
