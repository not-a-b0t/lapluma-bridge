# -*- coding: utf-8 -*-
"""桥接支持 sing: 前缀（用预置歌曲旋律 + 羽毛笔音色唱）。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_sing')
src = open(SRC, encoding='utf-8').read()
orig = len(src)

# 1) 入口分支：tts: 与 sing: 都进 sendVoiceByTtsForV2，用 mode 区分
old = """    const rawVoiceRef = String(voiceRef ?? '').trim();
    if (/^tts[:：]/i.test(rawVoiceRef)) {
      return await sendVoiceByTtsForV2(key, rawVoiceRef.replace(/^tts[:：]\\s*/i, ''), { label, verify, readback, audio, vc });
    }"""
new = """    const rawVoiceRef = String(voiceRef ?? '').trim();
    const voiceMode = /^sing[:：]/i.test(rawVoiceRef) ? 'sing' : (/^tts[:：]/i.test(rawVoiceRef) ? 'tts' : null);
    if (voiceMode) {
      const spoken = rawVoiceRef.replace(/^(?:tts|sing)[:：]\\s*/i, '');
      return await sendVoiceByTtsForV2(key, spoken, { label, verify, readback, audio, vc, mode: voiceMode });
    }"""
if old not in src:
    print('ANCHOR1_MISS')
    raise SystemExit(2)
src = src.replace(old, new, 1)

# 2) 函数签名 + 端点选择
old_sig = """  async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc } = {}) {
    const say = String(text ?? '').trim();
    if (!say) throw new Error('tts: 后面要跟要说的话，例如 tts:博士，我在的');"""
new_sig = """  async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc, mode = 'tts' } = {}) {
    const say = String(text ?? '').trim();
    if (!say) throw new Error(`${mode}: 后面要跟要说的话`);"""
if old_sig not in src:
    print('ANCHOR2_MISS')
    raise SystemExit(3)
src = src.replace(old_sig, new_sig, 1)

old_fetch = """    const t0 = Date.now();
    let res;
    try {
      res = await fetch(vc.ttsUrl, {"""
new_fetch = """    const endpoint = mode === 'sing' ? vc.ttsUrl.replace(/\\/tts\\/?$/, '/sing') : vc.ttsUrl;
    const t0 = Date.now();
    let res;
    try {
      res = await fetch(endpoint, {"""
if old_fetch not in src:
    print('ANCHOR3_MISS')
    raise SystemExit(4)
src = src.replace(old_fetch, new_fetch, 1)

old_err = """      throw new Error(`TTS 服务连不上（${vc.ttsUrl}）：${error?.message ?? error}`);"""
new_err = """      throw new Error(`TTS 服务连不上（${endpoint}）：${error?.message ?? error}`);"""
if old_err not in src:
    print('ANCHOR4_MISS')
    raise SystemExit(5)
src = src.replace(old_err, new_err, 1)

old_log = """    log(`[voice] tts 合成完成 ${(buf.length / 1024).toFixed(0)} KB / ${((Date.now() - t0) / 1000).toFixed(1)}s：${say.slice(0, 30)}`);"""
new_log = """    log(`[voice] ${mode} 合成完成 ${(buf.length / 1024).toFixed(0)} KB / ${((Date.now() - t0) / 1000).toFixed(1)}s：${say.slice(0, 30)}`);"""
if old_log not in src:
    print('ANCHOR5_MISS')
    raise SystemExit(6)
src = src.replace(old_log, new_log, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig, '->', len(src))
