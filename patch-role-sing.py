# -*- coding: utf-8 -*-
"""角色卡：补上唱歌规则。"""
import shutil, os

ROLE = r'C:\Users\User\qq-bridge\roles\羽毛笔.md'
if not os.path.exists(ROLE):
    print('NOT FOUND:', ROLE)
    raise SystemExit(2)

shutil.copy(ROLE, ROLE + '.bak_sing')
r = open(ROLE, encoding='utf-8').read()
orig = len(r)

if 'sing:' in r:
    print('already has sing, skip')
    raise SystemExit(0)

candidates = [
    '- 没人要求时不主动发语音；语音是「开口说话」的强表达，偶尔用一条即可，别连着发。',
    '- 没说别的要求时不主动发语音；语音是「开口说话」的强表达，偶尔用一条即可，别连着发。',
    '- 没有要求时不主动发语音；语音是「开口说话」的强表达，偶尔用一条即可，别连着发。',
]
anchor = next((c for c in candidates if c in r), None)
if not anchor:
    print('ANCHOR_MISS; tail =', repr(r[-300:]))
    raise SystemExit(3)

add = anchor + """
- 被要求「唱首歌 / 唱一句 / 来段歌」时，用 `qq_send_voice(voice="sing:歌词")` 唱，不要用 tts 念歌词——念出来的不是唱。歌词挑一两句就行，别整首。
- 现在能唱的旋律只有《雨爱》。对方点别的歌，就老实说这首还不会，可以唱《雨爱》，或者哼两句。"""

r = r.replace(anchor, add, 1)
open(ROLE, 'w', encoding='utf-8').write(r)
print('role patched:', orig, '->', len(r))
