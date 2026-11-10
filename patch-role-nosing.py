# -*- coding: utf-8 -*-
"""人格：唱 = 放整首翻唱，不再「唱一句」。"""
import re, shutil

P = r'C:\Users\User\qq-bridge\roles\羽毛笔.md'
shutil.copy(P, P + '.bak_nosing')
r = open(P, encoding='utf-8').read()
orig = len(r)

# 找到含「sing:歌名」那一行（可能是以 "- " 开头的整条规则）
lines = r.split('\n')
idx = None
for i, line in enumerate(lines):
    if 'sing:歌名' in line or 'sing:歌' in line:
        idx = i
        break

if idx is None:
    print('NO_SING_LINE')
    raise SystemExit(2)

print('原行:', lines[idx][:200])

new_line = ('- 被要求「唱首歌 / 来一首 / 点歌」时，用 `qq_send_voice(voice="sing:歌名")` 直接放已经做好的整首翻唱。'
            '**不要给歌词，也不要说「我唱一句」**——现在只会整首播放，不会照着词现唱。')
lines[idx] = new_line

r = '\n'.join(lines)
open(P, 'w', encoding='utf-8').write(r)
print('role patched:', orig, '->', len(r))

# 复查：还有没有「唱一句」「歌词」之类的残留引导
for i, line in enumerate(r.split('\n')):
    if re.search(r'唱一句|照着词|歌词', line) and 'sing:' not in line:
        print(f'  可能残留 {i + 1}: {line[:140]}')
