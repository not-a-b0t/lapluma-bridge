# -*- coding: utf-8 -*-
"""修复 /api/socialV2/send-voice：tts: 请求不应先走 resolveVoicePathForV2。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_tts2')
src = open(SRC, encoding='utf-8').read()
orig = src

old = """          // 只要名字（解析）不要内容（预览）：dry-run 也必须经过与真发相同的解析与校验。
          let resolved;
          try {
            resolved = resolveVoicePathForV2(body.voice ?? body.file ?? '');
          } catch (error) {
            sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
            return;
          }"""
new = """          // 只要名字（解析）不要内容（预览）：dry-run 也必须经过与真发相同的解析与校验。
          // tts: 前缀走的是「现场合成」，没有库内文件可解析，直接交给 sendVoiceForV2。
          const rawVoice = String(body.voice ?? body.file ?? '').trim();
          const isTtsRequest = /^tts[:：]/i.test(rawVoice);
          let resolved = null;
          if (!isTtsRequest) {
            try {
              resolved = resolveVoicePathForV2(rawVoice);
            } catch (error) {
              sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
              return;
            }
          }"""
assert src.count(old) == 1, f'anchor count={src.count(old)}'
src = src.replace(old, new)

# dryRun 对 tts 请求给出明确说明（不合成，避免白烧 GPU）
old2 = """            voiceBudgetCheck(key, voice);
            if (body.dryRun === true) {
              const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });"""
new2 = """            voiceBudgetCheck(key, voice);
            if (body.dryRun === true && isTtsRequest) {
              sendJson({ ok: true, dryRun: true, key, tts: true, detail: 'tts: 请求（dry-run 不合成音频）' });
              return;
            }
            if (body.dryRun === true) {
              const probe = await inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });"""
assert src.count(old2) == 1, f'dryrun anchor count={src.count(old2)}'
src = src.replace(old2, new2)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', len(orig), '->', len(src))
