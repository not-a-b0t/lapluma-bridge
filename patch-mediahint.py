# -*- coding: utf-8 -*-
"""让 [语音]/[视频] 占位符自带工具指引，模型看到就知道该调哪个工具。"""
import shutil

# 1) 桥接：占位符带指引
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_mediahint')
src = open(SRC, encoding='utf-8').read()

old_rec = "case 'record': out.push('[语音]'); break;"
new_rec = "case 'record': out.push('[语音（对方发的语音，要听内容就调 qq_transcribe_voice）]'); break;"
if old_rec not in src:
    print('REC_MISS')
    raise SystemExit(2)
src = src.replace(old_rec, new_rec, 1)

old_vid = "case 'video': out.push('[视频]'); break;"
new_vid = "case 'video': out.push('[视频（对方发的视频，要看内容就调 qq_video_frames）]'); break;"
if old_vid not in src:
    print('VID_MISS')
    raise SystemExit(3)
src = src.replace(old_vid, new_vid, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('bridge patched')

# 2) 人格：把「明确要求」写得更硬
ROLE = r'C:\qq-bridge\roles\羽毛笔.md'
shutil.copy(ROLE, ROLE + '.bak_mediahint')
r = open(ROLE, encoding='utf-8').read()

old = '- 只有对方**明确要求**时才动手：说「听听这条」「说了什么」「翻译一下这段」→ 调 `qq_transcribe_voice`；说「看看这个视频」「视频里是什么」→ 调 `qq_video_frames`。'
new = ('- 看到 `[语音（…）]` 或 `[视频（…）]` 标记时：只要对方的话里有任何「听/说/讲/内容/是什么/看看/翻译」这类意思，'
       '就**必须**先调对应工具再回答（语音 → `qq_transcribe_voice`，视频 → `qq_video_frames`），'
       '不要凭上下文猜、也不要说「我听不到」。只有对方完全没提到这条媒体时，才可以放着不管。')

if old not in r:
    print('ROLE_MISS')
    import sys
    i = r.find('## 十四')
    print(repr(r[i:i + 300]))
    raise SystemExit(4)
r = r.replace(old, new, 1)
open(ROLE, 'w', encoding='utf-8').write(r)
print('role patched')
