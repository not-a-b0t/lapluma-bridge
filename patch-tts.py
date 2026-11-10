# -*- coding: utf-8 -*-
"""给 qq-bridge 打补丁：让 qq_send_voice 支持 `tts:文本` —— 现场用羽毛笔训练的音色合成后发送。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_tts')
src = open(SRC, encoding='utf-8').read()
orig = src

# ---- 1) voiceCfg 增加 ttsUrl ----
old1 = """      autoReadback: v.autoReadback !== false
    };
  }"""
new1 = """      autoReadback: v.autoReadback !== false,
      ttsUrl: String(v.ttsUrl ?? '').trim()
    };
  }"""
assert src.count(old1) == 1, f'voiceCfg anchor count={src.count(old1)}'
src = src.replace(old1, new1)

# ---- 2) sendVoiceForV2 入口加 tts: 分支 ----
old2 = """  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {
    const vc = voiceCfg();
    if (!vc.enabled) throw new Error('语音功能已关闭（socialV2.voice.enabled=false）');
    const resolved = resolveVoicePathForV2(voiceRef);"""
new2 = """  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {
    const vc = voiceCfg();
    if (!vc.enabled) throw new Error('语音功能已关闭（socialV2.voice.enabled=false）');
    const rawVoiceRef = String(voiceRef ?? '').trim();
    if (/^tts[:：]/i.test(rawVoiceRef)) {
      return await sendVoiceByTtsForV2(key, rawVoiceRef.replace(/^tts[:：]\\s*/i, ''), { label, verify, readback, audio, vc });
    }
    const resolved = resolveVoicePathForV2(voiceRef);"""
assert src.count(old2) == 1, f'sendVoiceForV2 anchor count={src.count(old2)}'
src = src.replace(old2, new2)

# ---- 3) 插入 sendVoiceByTtsForV2 ----
anchor3 = """  // 发送一个收藏表情（按 emoji_id/url/md5 解析，发图片段）。"""
new3 = """  /**
   * 用外部 TTS（本机 GPT-SoVITS）现场合成一段话，再当语音发出去。
   *
   * 只服务 `tts:` 前缀。合成结果写进语音库目录下的 tts/ 子目录，
   * 所以后续仍然走 resolveVoicePathForV2 的安全边界（AI 只能发库内文件）。
   * 没有配置 socialV2.voice.ttsUrl 时直接报错，不会静默退回语音库。
   */
  async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc } = {}) {
    const say = String(text ?? '').trim();
    if (!say) throw new Error('tts: 后面要跟要说的话，例如 tts:博士，我在的');
    if (!vc.ttsUrl) throw new Error('TTS 未配置（socialV2.voice.ttsUrl 为空）；只能用语音库里的现成文件');
    if (say.length > 300) throw new Error(`tts: 文本太长（${say.length} 字，最多 300）`);

    const t0 = Date.now();
    let res;
    try {
      res = await fetch(vc.ttsUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: say }),
        signal: AbortSignal.timeout(180000)
      });
    } catch (error) {
      throw new Error(`TTS 服务连不上（${vc.ttsUrl}）：${error?.message ?? error}`);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`TTS 合成失败 HTTP ${res.status}${detail ? '：' + detail.slice(0, 120) : ''}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('TTS 返回了空音频');

    const outDir = path.join(vc.dir, 'tts');
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `tts-${stamp}.mp3`;
    fs.writeFileSync(path.join(outDir, name), buf);
    log(`[voice] tts 合成完成 ${(buf.length / 1024).toFixed(0)} KB / ${((Date.now() - t0) / 1000).toFixed(1)}s：${say.slice(0, 30)}`);

    // 只保留最近 40 条合成结果，避免刷爆磁盘
    try {
      const olds = fs.readdirSync(outDir)
        .filter((n) => n.endsWith('.mp3'))
        .map((n) => ({ n, t: fs.statSync(path.join(outDir, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t)
        .slice(40);
      for (const o of olds) fs.rmSync(path.join(outDir, o.n), { force: true });
    } catch {}

    return await sendVoiceForV2(key, `tts/${name}`, { label, verify, readback, audio });
  }

  // 发送一个收藏表情（按 emoji_id/url/md5 解析，发图片段）。"""
assert src.count(anchor3) == 1, f'emoji anchor count={src.count(anchor3)}'
src = src.replace(anchor3, new3)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched ok, size', len(orig), '->', len(src))
