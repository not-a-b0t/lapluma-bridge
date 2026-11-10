# -*- coding: utf-8 -*-
"""sing 分支的返回值补上 file 字段（路由用 path.basename(sent.file) 拼响应）。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()

old = "        return { ...sentCover, song: cover.song, readback: null };"
new = ("        return { ...sentCover, file: cover.file, song: cover.song, readback: null };")

if old not in src:
    print('ANCHOR_MISS')
    raise SystemExit(2)

src = src.replace(old, new, 1)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched')
