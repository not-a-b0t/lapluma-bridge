const prompt = [
  '请严格参考附带的角色立绘，画一张《明日方舟》干员「羽毛笔」（La Pluma）的全身立绘。',
  '外观：黎博利（渡鸦原型）少女，黑色短发带灰色耳羽/挑染，头顶一撮呆毛，蓝灰色眼睛，银色钢笔尖形状发卡；',
  '穿黑色高领无袖背心，配战术挂具和腿带，肩上滑落一件毛领军机能风外套，背后是黑色面料灰色内衬的连帽大衣；',
  '手持一柄比她本人还高的巨型机械镰刀；表情安静、无口、呆呆的，看镜头。',
  '画风：明日方舟官方立绘风格，干净线稿，厚涂上色，纯色浅灰背景，全身构图。'
].join('');

const r = await fetch('http://127.0.0.1:8899/generate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt, mode: 'self', width: 768, height: 1024 }),
  signal: AbortSignal.timeout(600000)
});
const j = await r.json().catch(() => ({}));
console.log('status', r.status, 'ok', j.ok, 'model', j.model, 'bytes', j.bytes, 'seconds', j.seconds, 'error', j.error);
if (j.ok && j.base64) {
  const fs = await import('node:fs');
  fs.writeFileSync('C:/qq-bridge/img/self_test.jpg', Buffer.from(j.base64, 'base64'));
  console.log('saved C:/qq-bridge/img/self_test.jpg');
}
