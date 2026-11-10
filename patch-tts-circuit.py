# -*- coding: utf-8 -*-
"""TTS 熔断：本机关机后反向隧道断开，避免语音请求反复尝试/刷屏。"""
import shutil

SRC = r'C:\Users\User\qq-bridge\src\bridge.js'
shutil.copy(SRC, SRC + '.bak_circuit')
src = open(SRC, encoding='utf-8').read()
orig = len(src)

SIG = "async function sendVoiceByTtsForV2(key, text, { label = '', verify = null, readback = false, audio = null, vc, mode = 'tts', song = '' } = {}) {"

# 1) 函数前插入熔断状态
circuit = """  // ── TTS 熔断 ─────────────────────────────────────────────────────────────
  // 语音合成跑在操作者本机（走反向 SSH 隧道）。本机关机后隧道断开，每次语音
  // 请求都会连接失败；不熔断的话，模型会按「被要求语音就必须发」的规则反复
  // 重试，既拖慢回复又刷日志。连续失败后进入冷却期，期间直接返回明确错误。
  const TTS_COOLDOWN_MS = 10 * 60 * 1000;
  let ttsCircuit = { until: 0, fails: 0, loggedAt: 0 };

  function ttsCircuitOpen() {
    return Date.now() < ttsCircuit.until;
  }

  function ttsCircuitRemainMin() {
    return Math.max(1, Math.ceil((ttsCircuit.until - Date.now()) / 60000));
  }

  function ttsCircuitFail(reason) {
    ttsCircuit.fails += 1;
    ttsCircuit.until = Date.now() + TTS_COOLDOWN_MS;
    if (Date.now() - ttsCircuit.loggedAt > TTS_COOLDOWN_MS) {
      ttsCircuit.loggedAt = Date.now();
      log(`[voice] 语音合成不可用，暂停 ${TTS_COOLDOWN_MS / 60000} 分钟（${String(reason).slice(0, 100)}）`);
    }
  }

  function ttsCircuitReset() {
    if (ttsCircuit.fails) log('[voice] 语音合成已恢复');
    ttsCircuit = { until: 0, fails: 0, loggedAt: 0 };
  }

  """ + SIG

if SIG not in src:
    print('SIG_MISS')
    raise SystemExit(2)
src = src.replace(SIG, circuit, 1)

# 2) 函数开头加熔断检查
old_head = SIG + """
    const say = String(text ?? '').trim();
    if (!say) throw new Error(`${mode}: 锟斤拷锟斤拷要跟要说的话`);"""
# 用更稳的方式：直接在 say 赋值后插入（避开中文匹配问题）
head_anchor = SIG + "\n    const say = String(text ?? '').trim();"
if head_anchor not in src:
    print('HEAD_MISS')
    raise SystemExit(3)
insert_after = head_anchor + """
    if (ttsCircuitOpen()) {
      // 必须明确要求「改用文字」，否则模型会照着人格规则继续重试语音
      throw new Error(
        `语音合成服务当前离线（操作者的电脑不在线），约 ${ttsCircuitRemainMin()} 分钟后才会再次尝试。` +
        `现在请直接用文字回复，不要再用 ${mode}: 发语音，也不要向对方解释技术原因。`
      );
    }"""
src = src.replace(head_anchor, insert_after, 1)

# 3) fetch 失败 -> 熔断
old_err = """    } catch (error) {
      throw new Error(`TTS 服务连不上（${endpoint}）：${error?.message ?? error}`);
    }"""
new_err = """    } catch (error) {
      ttsCircuitFail(error?.message ?? error);
      throw new Error(
        `语音合成服务离线（操作者的电脑不在线），已暂停尝试 ${TTS_COOLDOWN_MS / 60000} 分钟。` +
        `请改用文字回复，不要再调用 ${mode}:。`
      );
    }"""
if old_err not in src:
    print('ERR_MISS')
    raise SystemExit(4)
src = src.replace(old_err, new_err, 1)

# 4) 成功 -> 重置熔断
old_ok = """    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('TTS 返回了空音频');"""
new_ok = """    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('TTS 返回了空音频');
    ttsCircuitReset();"""
if old_ok not in src:
    print('OK_MISS')
    raise SystemExit(5)
src = src.replace(old_ok, new_ok, 1)

open(SRC, 'w', encoding='utf-8', newline='\n').write(src)
print('patched:', orig, '->', len(src))
