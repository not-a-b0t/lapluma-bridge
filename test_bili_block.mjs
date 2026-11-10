// 测试 bridge 实际使用的 buildBiliBriefBlock（模拟一条群消息）
import { buildBiliBriefBlock } from './src/bili-brief.js';

const fake = {
  unread: [{
    seq: 1,
    messageId: 'test',
    sender: 'tester',
    userId: '1',
    text: '看看这个 https://www.bilibili.com/video/BV1GJ411x7h7',
    plain: '看看这个 https://www.bilibili.com/video/BV1GJ411x7h7',
    isSelf: false,
    media: [],
    time: Date.now()
  }]
};
try {
  const t0 = Date.now();
  const r = await buildBiliBriefBlock(fake);
  console.log('elapsed', Date.now() - t0, 'ms');
  console.log('has text', !!r?.text, 'has image', !!r?.image);
  if (r?.text) console.log(r.text.slice(0, 700));
} catch (e) {
  console.log('ERR', e?.message ?? e);
}
