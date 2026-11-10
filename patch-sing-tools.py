# -*- coding: utf-8 -*-
"""MCP 工具描述 + 角色卡：补上 sing: 唱歌用法。"""
import shutil

# ---------- 1) MCP 工具描述 ----------
MCP = r'C:\Users\User\qq-bridge\src\mcp-snowluma-safe.js'
shutil.copy(MCP, MCP + '.bak_sing')
src = open(MCP, encoding='utf-8').read()
orig = len(src)

old = "或写成 `tts:要说的内容` 让羽毛笔用自己的音色现场合成（最多 300 字，约 10~20 秒）'),"
new = ("或写成 `tts:要说的内容` 让羽毛笔用自己的音色现场合成（最多 300 字，约 10~20 秒）；"
       "想让它**唱歌**就用 `sing:歌词`（跟着预置歌曲的旋律唱，音色仍是羽毛笔的，约 10~20 秒）'),")
if old not in src:
    print('MCP_ANCHOR_MISS')
    raise SystemExit(2)
src = src.replace(old, new, 1)

old2 = "⑥ 想让羽毛笔用自己的音色说任意内容时，voice 传 `tts:要说的话`"
new2 = ("⑥ 想让羽毛笔唱歌时，voice 传 `sing:歌词`（目前有《雨爱》的旋律可用），"
        "被要求「唱首歌」时用这个而不是 tts；")
if old2 in src:
    src = src.replace(old2, new2 + "想让羽毛笔用自己的音色说任意内容时，voice 传 `tts:要说的话`", 1)
else:
    print('MCP_ANCHOR2_MISS（可忽略）')

open(MCP, 'w', encoding='utf-8', newline='\n').write(src)
print('mcp patched:', orig, '->', len(src))

# ---------- 2) 角色卡 ----------
ROLE = r'C:\qq-bridge\roles\羽毛笔.md'
shutil.copy(ROLE, ROLE + '.bak_sing')
r = open(ROLE, encoding='utf-8').read()
r_orig = len(r)

if 'sing:' in r:
    print('role already has sing')
else:
    anchor = '- 没说别的要求时不主动发语音；语音是「开口说话」的强表达，偶尔用一条即可，别连着发。'
    if anchor not in r:
        anchor = '- 没人要求时不主动发语音；语音是「开口说话」的强表达，偶尔用一条即可，别连着发。'
    add = anchor + """
- 被要求「唱首歌 / 唱一句 / 来段歌」时，用 `qq_send_voice(voice="sing:歌词")` 唱，不要用 tts 念歌词——念出来的不是唱。歌词自己挑一两句就好，别整首。
- 现在能唱的旋律只有《雨爱》。对方点别的歌，就老实说这首还不会，可以唱《雨爱》或者哼两句。"""
    if anchor in r:
        r = r.replace(anchor, add, 1)
        open(ROLE, 'w', encoding='utf-8').write(r)
        print('role patched:', r_orig, '->', len(r))
    else:
        print('ROLE_ANCHOR_MISS')
