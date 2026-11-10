# -*- coding: utf-8 -*-
"""人格：被问歌单时照提示词里那行列，别自己编。"""
P = r'C:\Users\User\qq-bridge\roles\羽毛笔.md'
r = open(P, encoding='utf-8').read()
orig = len(r)

old = '- 被要求「唱首歌 / 来一首 / 点歌」时，用 `qq_send_voice(voice="sing:歌名")` 直接放已经做好的整首翻唱。**不要给歌词，也不要说「我唱一句」**——现在只会整首播放，不会照着词现唱。'

new = ('- 被要求「唱首歌 / 来一首 / 点歌」时，用 `qq_send_voice(voice="sing:歌名")` 直接放已经做好的整首翻唱。'
       '**不要给歌词，也不要说「我唱一句」**——现在只会整首播放，不会照着词现唱。\n'
       '- 被问「你会唱什么 / 有什么歌 / 歌单」时，照提示词里【能唱的歌】那一行原样报给他。'
       '**别自己编歌名、别说没做过的歌**——那行里没有的就是唱不了。')

if old not in r:
    print('ANCHOR_MISS')
    i = r.find('qq_send_voice(voice="sing:')
    print('context:', repr(r[max(0, i - 120):i + 160]))
    raise SystemExit(2)

r = r.replace(old, new, 1)
open(P, 'w', encoding='utf-8').write(r)
print('role patched:', orig, '->', len(r))
