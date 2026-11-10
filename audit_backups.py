# -*- coding: utf-8 -*-
import glob
import io
import os

marks = {
    'biliBrief': 'queueBiliBriefFollowUp',
    'biliGroup': 'biliGroupLast',
    'toolmap': "sendImage: 'qq_draw'",
    'singCover': '羽毛笔-${spoken}',
    'clip': 'clip = true',
    'affStages': 'AFFECTION_STAGES',
    'affBump': 'bumpAffectionV2',
    'affPersist': 'affection: Number.isFinite',
    'slim': 'startContextSlimV2',
    'antiAI': '评分式接单话',
    'kw': "mustReplyKeywords: ['羽毛笔'",
}

rows = []
for f in glob.glob('C:/qq-bridge/src/bridge.js*'):
    try:
        t = io.open(f, encoding='utf-8', errors='replace').read()
    except Exception:
        continue
    got = {k: (v in t) for k, v in marks.items()}
    rows.append((sum(got.values()), len(t), os.path.basename(f), ''.join('1' if got[k] else '0' for k in marks)))
rows.sort(reverse=True)
print('order:', ' '.join(marks.keys()))
for score, size, name, bits in rows[:14]:
    print(score, size, name, bits)
