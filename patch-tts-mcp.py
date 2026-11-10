# -*- coding: utf-8 -*-
"""更新 MCP 工具描述：告诉模型 qq_send_voice 支持 tts: 前缀。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\mcp-snowluma-safe.js'
shutil.copy(SRC, SRC + '.bak_tts')
src = open(SRC, encoding='utf-8').read()
orig = src

old_desc_tail = "⑤ readback 只对「收到的」语音有意义（QQ 会转写别人的语音），自己发的语音一般拿不到转写文本，默认关闭，别依赖它。',"
new_desc_tail = ("⑤ readback 只对「收到的」语音有意义（QQ 会转写别人的语音），自己发的语音一般拿不到转写文本，默认关闭，别依赖它；"
                 "⑥ 想让羽毛笔用自己的音色说任意内容时，voice 传 `tts:要说的话`（例：`tts:博士，我在的，别担心`），"
                 "桥接会调本机 TTS 现场合成再发送——对方明确要求「用语音说」、或你想用声音表达情绪时用这个，普通文字聊天不要用；"
                 "tts 文本最多 300 字，合成约 10~20 秒，失败会报错而不是静默退回语音库。',")
assert src.count(old_desc_tail) == 1, f'desc anchor count={src.count(old_desc_tail)}'
src = src.replace(old_desc_tail, new_desc_tail)

old_voice = "voice: z.string().describe('语音库里的文件名（来自 qq_list_voices 的 name，可带子目录/可省略扩展名）'),"
new_voice = ("voice: z.string().describe('语音库里的文件名（来自 qq_list_voices 的 name，可带子目录/可省略扩展名）；"
             "或写成 `tts:要说的内容` 让羽毛笔用自己的音色现场合成（最多 300 字，约 10~20 秒）'),")
assert src.count(old_voice) == 1, f'voice anchor count={src.count(old_voice)}'
src = src.replace(old_voice, new_voice)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched mcp server:', len(orig), '->', len(src))
