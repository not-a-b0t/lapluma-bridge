# -*- coding: utf-8 -*-
"""唤醒提示词里实时注入「能唱的歌」：每次请求都扫目录，加歌即同步到所有会话。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()
orig = len(src)

# 1) 在 proactiveLine 之后插入歌单行
anchor = """    const proactiveLine = '【积极性】不要习惯性潜水：群里有你能接的话题就主动参与，偶尔插一句别人的话题也很正常；只有确实没话可说、对方已明确结束、或长时间没人说话时才潜水。\\n\\n';"""
addition = anchor + """
    // 歌单：每次拼提示词都重新扫 audio 目录，所以新加的歌会立刻出现在所有会话里。
    const coverSongs = listCoverSongs();
    const coverLine = coverSongs.length
      ? `【能唱的歌】${coverSongs.join('、')}（就这些，没有别的。有人问你会唱什么、让你列歌单，就照这行报给他；要放某首就用 qq_send_voice(voice="sing:歌名")，别改歌名、别现编新的）\\n\\n`
      : '';"""

if anchor not in src:
    print('ANCHOR1_MISS')
    raise SystemExit(2)
src = src.replace(anchor, addition, 1)

# 2) 拼进 base（放在积极性之后、表情策略之前）
old_base = "const base = roleLine + identityLine + tokenLine + affinityLine + initialPromptLine + personaLine + antiAiLine + proactiveLine + stickerLine + replyLine + statusLine + wakeLine + memoryLine + participationLine + preSleepLine + timeSenseLine;"
new_base = "const base = roleLine + identityLine + tokenLine + affinityLine + initialPromptLine + personaLine + antiAiLine + proactiveLine + coverLine + stickerLine + replyLine + statusLine + wakeLine + memoryLine + participationLine + preSleepLine + timeSenseLine;"

if old_base not in src:
    print('ANCHOR2_MISS')
    raise SystemExit(3)
src = src.replace(old_base, new_base, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig, '->', len(src))
