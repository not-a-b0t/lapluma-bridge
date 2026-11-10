# -*- coding: utf-8 -*-
"""修正 /api/socialV2/send-voice 的路由判断：sing: 也要跳过语音库解析。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()

old = "          const isTtsRequest = /^tts[:：]/i.test(rawVoice);"
new = "          const isTtsRequest = /^(?:tts|sing)[:：]/i.test(rawVoice);"

if old not in src:
    print('ANCHOR_MISS')
    # 打印附近内容帮助定位
    i = src.find('isTtsRequest')
    print('context:', repr(src[i - 120:i + 120]) if i >= 0 else 'not found')
    raise SystemExit(2)

src = src.replace(old, new, 1)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched route check')
