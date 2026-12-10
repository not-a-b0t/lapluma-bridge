const drawDecisions = new Set(['draw', 'imagine']);
// 2026-12-09：song 从 voice 桶拆出。原来两者共用 voice 配额与 60 秒/人冷却，
// 导致「先发语音再点歌」必然 deny=busy，且连点第二首必失败。
// 点歌只是放一段已有音频，成本和语音合成不是一回事，额度应分开记。
const voiceDecisions = new Set(['voice']);
const songDecisions = new Set(['song']);
const lowDecisions = new Set(['search', 'bili']);
const observedDirect = new Set(['draw', 'search', 'remind', 'bili']);
const directLabels = new Map([
  ['imagine', '生图异常'], ['voice', '语音异常'], ['sticker', '表情异常'],
  ['dice', '骰子异常'], ['song', '点歌异常'], ['qzone', '空间互动异常'],
]);

export function guardedCapabilityCategory(decision) {
  if (drawDecisions.has(decision)) return 'draw';
  if (voiceDecisions.has(decision)) return 'voice';
  if (songDecisions.has(decision)) return 'song';
  return lowDecisions.has(decision) ? 'low' : '';
}

export function createQqCapabilityDispatch({ handlers, observe, log, now = Date.now }) {
  const run = (decision, key, reason) => {
    const handler = handlers[decision];
    return directLabels.has(decision) ? handler(key, reason) : handler(key);
  };
  return {
    // Caller reserves against the inbound event before dispatch and owns any user-visible fallback.
    async runGuarded(decision, key, reason, release) {
      const started = now();
      let ok = false;
      try {
        ok = await run(decision, key, reason);
        observe(decision, ok, started);
      } catch (error) {
        observe(decision, false, started);
        log('[quota] ' + key + ' ' + decision + ' 执行异常：' + (error?.message ?? error));
      } finally {
        release();
      }
      return ok;
    },
    // Direct dispatch stays non-blocking. No policy or inbound-event selection lives here.
    startDirect(decision, key, reason, fallback) {
      const observed = observedDirect.has(decision);
      if (!observed && !directLabels.has(decision)) return false;
      const started = observed ? now() : undefined;
      void run(decision, key, reason)
        .then((ok) => {
          if (observed) observe(decision, ok, started);
          if (!ok) fallback();
        })
        .catch((error) => {
          if (observed) observe(decision, false, started);
          log('[fast] ' + (observed ? decision + ' 异常' : directLabels.get(decision)) + '：' + (error?.message ?? error));
          fallback();
        });
      return true;
    },
  };
}
