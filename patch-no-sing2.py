# -*- coding: utf-8 -*-
"""重新应用「取消点歌片段」：sing 改为直接发整首翻唱（文件被外部改回旧版后重打）。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_nosing2')
src = open(SRC, encoding='utf-8').read()
orig = len(src)

old = """      if (voiceMode === 'sing') {
        // `sing:歌名|歌词`：指定参考歌曲；不写歌名就用默认参考（雨爱）
        const m = /^([^|｜\\r\\n]{1,24})[|｜]([\\s\\S]+)$/.exec(spoken);
        if (m) { song = m[1].trim(); spoken = m[2].trim(); }
      }
      return await sendVoiceByTtsForV2(key, spoken, { label, verify, readback, audio, vc, mode: voiceMode, song });"""

new = """      if (voiceMode === 'sing') {
        // 点歌：只发训练好的整首翻唱（RVC），忽略歌词。
        // 以前这里会送进 TTS 现唱 5~7 秒，音色会掺原唱，听着像两个人叠唱。
        const want = String(spoken).replace(/[|｜][\\s\\S]*$/, '').trim();
        const cover = findCoverFile(want);
        if (!cover) {
          const all = listCoverSongs();
          throw new Error(
            `没有「${want || '这首'}」的翻唱。现在能放：${all.length ? all.join('、') : '（暂无）'}。` +
            `要听就说要听哪一首，别给歌词——我不会照着词现唱，只会放已经做好的整首。`
          );
        }
        voiceBudgetCheck(key, vc);
        const sentCover = await sendVoiceV2(key, cover.file, { guard: true, audit: true, audio });
        voiceBudgetCommit(key);
        recordVoiceSentV2(key, sentCover, label);
        log(`[voice] ${key} 已发送翻唱 ${path.basename(cover.file)} (${sentCover.detail})`);
        appendActivity(`${key} [voice] 发送翻唱 ${path.basename(cover.file)}`);
        return { ...sentCover, file: cover.file, song: cover.song, readback: null };
      }
      return await sendVoiceByTtsForV2(key, spoken, { label, verify, readback, audio, vc, mode: voiceMode, song });"""

if old not in src:
    print('ANCHOR_MISS')
    raise SystemExit(2)

src = src.replace(old, new, 1)
open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig, '->', len(src))
