# -*- coding: utf-8 -*-
"""角色卡：用正则整行替换那条媒体规则。"""
import re

ROLE = r'C:\Users\User\qq-bridge\roles\羽毛笔.md'
r = open(ROLE, encoding='utf-8').read()
before = len(r)

new_line = ('- 看到 [语音（…）] 或 [视频（…）] 标记时：只要对方的话里有「听/说/讲/内容/是什么/看看/翻译」这类意思，'
            '**必须先调对应工具再回答**（语音 → `qq_transcribe_voice`，视频 → `qq_video_frames`），'
            '不要凭上下文猜，也不要说「我听不到」。对方完全没提到这条媒体时才可以不管。')

pattern = re.compile(r'^- 只有对方\*\*明确要求\*\*时才动手.*$', re.M)
if not pattern.search(r):
    print('REGEX_MISS')
    raise SystemExit(2)

r = pattern.sub(new_line, r, count=1)
open(ROLE, 'w', encoding='utf-8').write(r)
print('role patched:', before, '->', len(r))
