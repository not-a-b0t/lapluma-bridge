# -*- coding: utf-8 -*-
"""补上 findCoverFile（sing 分支引用它，但文件被外部改动后丢了）。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()

if 'function findCoverFile' in src:
    print('已经存在，无需补')
    raise SystemExit(0)

# 插在 sendVoiceForV2 之前
anchor = "  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {"
insert = """  // 从语音库里按歌名找完整翻唱歌（先精确，再包含匹配）。
  function findCoverFile(name) {
    const want = String(name ?? '').trim();
    if (!want) return null;
    const all = listCoverSongs();
    const exact = all.find((s) => s === want);
    const pick = exact ?? all.find((s) => want.includes(s)) ?? null;
    if (!pick) return null;
    return { song: pick, file: path.join(ROOT, 'audio', `羽毛笔-RVC-${pick}.mp3`) };
  }

""" + anchor

if anchor not in src:
    print('ANCHOR_MISS')
    raise SystemExit(2)

src = src.replace(anchor, insert, 1)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('inserted findCoverFile, size ->', len(src))
