# -*- coding: utf-8 -*-
"""修 qq_list_voices 描述：它现在直接教模型"想发语音就先调我"，把 tts 路径挡死了。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\mcp-snowluma-safe.js'
shutil.copy(SRC, SRC + '.bak_tts2')
src = open(SRC, encoding='utf-8').read()

old = "'查看可用的语音库（qq-bridge 的 audio 目录里准备好的音频文件）：文件名、时长、大小。想发语音前先调用这个看有哪些能发（名字用返回的 name）。返回里 limits 是时长/体积/频率上限。语音库里没有合适内容时不要硬发，也不要假装发了语音。',"
new = ("'查看语音库（qq-bridge/audio 里预先准备好的音频文件）：文件名、时长、大小。"
       "**只在两种情况下用**：① 对方点名要某句现成台词（如「说那句任命助理」）；② 对方要听《雨爱》之类的歌。"
       "**被要求「用语音说句话」但没指定现成台词时，不要调这个工具**——直接用 qq_send_voice 并让 voice 写成 `tts:你要说的话`，"
       "由 GPT-SoVITS 用你自己的音色现场合成，更自然也更符合对方要求。返回里 limits 是时长/体积/频率上限。',")

if old not in src:
    print('ANCHOR_MISS')
    raise SystemExit(2)
src = src.replace(old, new)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched list_voices desc')
