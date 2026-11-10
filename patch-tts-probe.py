# -*- coding: utf-8 -*-
"""熔断期内的轻量探测：本机恢复后最多 2 分钟内自动解除，不用干等 10 分钟。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_probe')
src = open(SRC, encoding='utf-8').read()
orig = len(src)

# 1) 在 ttsCircuitReset 后面加探测函数
anchor = """  function ttsCircuitReset() {
    if (ttsCircuit.fails) log('[voice] 语音合成已恢复');
    ttsCircuit = { until: 0, fails: 0, loggedAt: 0 };
  }"""
addition = anchor + """

  // 冷却期内每 2 分钟做一次极轻的连通性探测：本机重新开机后不必干等满 10 分钟。
  let ttsProbeAt = 0;
  async function ttsServiceBack(vc) {
    if (Date.now() - ttsProbeAt < 2 * 60 * 1000) return false;
    ttsProbeAt = Date.now();
    try {
      const healthUrl = String(vc.ttsUrl || '').replace(/\\/tts\\/?$/, '/health');
      const r = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch {
      return false;
    }
  }"""

if anchor not in src:
    print('ANCHOR1_MISS')
    raise SystemExit(2)
src = src.replace(anchor, addition, 1)

# 2) 熔断分支：先探测
old_branch = """    if (ttsCircuitOpen()) {
      // 必须明确要求「改用文字」，否则模型会照着人格规则继续重试语音
      throw new Error(
        `语音合成服务当前离线（操作者的电脑不在线），约 ${ttsCircuitRemainMin()} 分钟后才会再次尝试。` +
        `现在请直接用文字回复，不要再用 ${mode}: 发语音，也不要向对方解释技术原因。`
      );
    }"""
new_branch = """    if (ttsCircuitOpen()) {
      // 冷却期内先探测一次（最多每 2 分钟）：本机重新上线就立刻放行
      if (await ttsServiceBack(vc)) {
        ttsCircuitReset();
        log('[voice] 探测到语音服务已恢复，解除熔断');
      } else {
        // 必须明确要求「改用文字」，否则模型会照着人格规则继续重试语音
        throw new Error(
          `语音合成服务当前离线（操作者的电脑不在线），约 ${ttsCircuitRemainMin()} 分钟后才会再次尝试。` +
          `现在请直接用文字回复，不要再用 ${mode}: 发语音，也不要向对方解释技术原因。`
        );
      }
    }"""
if old_branch not in src:
    print('ANCHOR2_MISS')
    raise SystemExit(3)
src = src.replace(old_branch, new_branch, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig, '->', len(src))
