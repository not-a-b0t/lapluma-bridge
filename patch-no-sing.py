# -*- coding: utf-8 -*-
"""取消「点歌片段」：sing: 不再现场合成歌词，改为直接发语音库里的 RVC 完整翻唱。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_nosing')
src = open(SRC, encoding='utf-8').read()
orig = len(src)

# ── 1) 在 sendVoiceForV2 之前插入翻唱查找辅助函数 ──
anchor = "  async function sendVoiceForV2(key, voiceRef, { label = '', verify = null, readback = false, audio = null } = {}) {"
helpers = """  // ── 完整翻唱（RVC 训练好整首）─────────────────────────────────────────────
  // 以前 `sing:歌名|歌词` 会送进 TTS 现场唱 5~7 秒，但那种合成用的是原唱那
  // 一句当参考，音色会掺进原唱本人的嗓音，听感像两个人叠着唱。现在改成：
  // 只认「要听哪一首」，直接把语音库里训练好的整首发出去，不再现场合成。
  function coverAudioDir() {
    return path.join(ROOT, 'audio');
  }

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

  function findCoverFile(name) {
    const want = String(name ?? '').trim();
    if (!want) return null;
    const all = listCoverSongs();
    // 先精确，再包含匹配（「想听下山了」也能命中「下山」）
    const exact = all.find((s) => s === want);
    const pick = exact ?? all.find((s) => want.includes(s)) ?? null;
    if (!pick) return null;
    return { song: pick, file: path.join(coverAudioDir(), `羽毛笔-RVC-${pick}.mp3`) };
  }

""" + anchor

if anchor not in src:
    print('ANCHOR1_MISS')
    raise SystemExit(2)
src = src.replace(anchor, helpers, 1)

# ── 2) 替换 sing 分支 ──
old_sing = """      if (voiceMode === 'sing') {
        // `sing:歌名|歌词`：指定参考歌曲；不写歌名就用默认参考（雨爱）
        const m = /^([^|｜\\r\\n]{1,24})[|｜]([\\s\\S]+)$/.exec(spoken);
        if (m) { song = m[1].trim(); spoken = m[2].trim(); }
      }"""

new_sing = """      if (voiceMode === 'sing') {
        // 点歌：只发训练好的整首翻唱，忽略歌词。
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
        return { ...sentCover, song: cover.song, readback: null };
      }"""

if old_sing not in src:
    print('ANCHOR2_MISS')
    i = src.find("if (voiceMode === 'sing')")
    print('context:', repr(src[i:i + 260]))
    raise SystemExit(3)
src = src.replace(old_sing, new_sing, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('bridge patched:', orig, '->', len(src))
