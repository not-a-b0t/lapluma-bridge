const SERVICES = ['bridge','dsh','snowluma','image','tts','asrProxy','stateDisk','ragDb.arknights','ragDb.pokemon','ragDb.bangdream','ragDb.jjk','ragDb.endfield','ragDb.deltaforce'];
const STATES = new Set(['up','down','degraded','disabled','unknown','unconfigured','unprobed','cold','low']);
const PURPOSES = ['fast','agent','agent-turn','vision','tts','asr','video'];
function finiteTime(value) { return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null; }

export function createConsoleObservability(now = Date.now) {
  const requests = new Map();
  return {
    note(purpose, started, status) {
      if (!PURPOSES.includes(purpose)) return;
      const kind = status === 'ok' || status === 'empty' || status === 'timeout' || /^err:(?:[1-5][0-9]{2}|[a-z-]{1,32})$/.test(status) ? status : 'unknown';
      const at = now();
      const point = { at, status: kind, ms: finiteTime(started) === null ? null : Math.max(0, at - started) };
      const row = requests.get(purpose) || {};
      row.latest = point;
      if (kind === 'ok') row.successAt = at;
      else row.failureAt = at;
      requests.set(purpose, row);
    },
    snapshot(saved, { bridge, dsh, snowluma, autoAsr, manualAsr }) {
      const at = now();
      const live = { bridge, dsh, snowluma };
      const sampledAt = finiteTime(saved?.updatedAt);
      const latest = Array.isArray(saved?.history) ? saved.history.at(-1)?.services : null;
      const stale = !sampledAt || at - sampledAt > 11 * 60_000;
      const modules = SERVICES.map((id) => {
        const state = live[id] ?? (!stale ? latest?.[id] : null);
        return { id, state: STATES.has(state) ? state : 'unknown', sampledAt: id in live ? at : sampledAt,
          lastSuccessAt: finiteTime(saved?.lastSuccess?.[id]) };
      });
      return { ok:true, at, modules, autoAsr: !!autoAsr, manualAsr: !!manualAsr,
        calls: PURPOSES.map((id) => ({ id, ...requests.get(id) })) };
    }
  };
}
