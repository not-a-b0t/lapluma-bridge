# -*- coding: utf-8 -*-
"""把「唱一句」从语音示例里去掉（现在不提供现唱）。"""
P = r'C:\Users\User\qq-bridge\roles\羽毛笔.md'
r = open(P, encoding='utf-8').read()
orig = len(r)

before = r
r = r.replace('「发条语音」「用语音说」「唱一句」「让我听听你的声音」', '「发条语音」「用语音说」「让我听听你的声音」')
r = r.replace('「发条语音 / 用语音说 / 唱一句 / 让我听听你的声音 / 来段语音」', '「发条语音 / 用语音说 / 让我听听你的声音 / 来段语音」')

open(P, 'w', encoding='utf-8').write(r)
print('patched:', orig, '->', len(r), '| changed:', r != before)

import re
left = [(i + 1, l) for i, l in enumerate(r.split('\n')) if '唱一句' in l]
print('remaining 唱一句 lines:', len(left))
for n, l in left:
    print(' ', n, l[:150])
