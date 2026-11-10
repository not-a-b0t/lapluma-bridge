# -*- coding: utf-8 -*-
"""补全翻唱查找所需的 coverAudioDir / listCoverSongs，并把 findCoverFile 改成用 coverAudioDir。"""
SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
src = open(SRC, encoding='utf-8').read()

if 'function listCoverSongs' in src:
    print('listCoverSongs 已存在')
else:
    anchor = "  // 从语音库里按歌名找完整翻唱歌（先精确，再包含匹配）。"
    insert = """  function coverAudioDir() {
    return path.join(ROOT, 'audio');
  }

  // 列出语音库里所有完整翻唱的歌名（扫目录，所以新加的歌自动出现在歌单里）。
  function listCoverSongs() {
    try {
      return fs.readdirSync(coverAudioDir())
        .filter((n) => n.startsWith('羽毛笔-RVC-') && n.toLowerCase().endsWith('.mp3'))
        .map((n) => n.replace(/^羽毛笔-RVC-/, '').replace(/\\.mp3$/i, ''))
        .sort();
    } catch {
      return [];
    }
  }

""" + anchor
    if anchor not in src:
        print('ANCHOR_MISS')
        raise SystemExit(2)
    src = src.replace(anchor, insert, 1)
    print('inserted coverAudioDir + listCoverSongs')

# findCoverFile 改用 coverAudioDir，保持一致
old_line = "    return { song: pick, file: path.join(ROOT, 'audio', `羽毛笔-RVC-${pick}.mp3`) };"
new_line = "    return { song: pick, file: path.join(coverAudioDir(), `羽毛笔-RVC-${pick}.mp3`) };"
if old_line in src:
    src = src.replace(old_line, new_line, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('size ->', len(src))

for k in ['function findCoverFile', 'function listCoverSongs', 'function coverAudioDir', '只会放已经做好的整首', '【能唱的歌】']:
    print(('OK  ' if k in src else 'MISS ') + k)
