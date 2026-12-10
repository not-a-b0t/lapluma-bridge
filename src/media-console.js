const MODES = ['default', 'self', 'text', 'edit'];
const modelName = (name) => typeof name === 'string' && /^[a-z0-9._/-]{1,100}$/i.test(name) ? name : null;
export async function readImageServiceStatus(request = fetch) {
  try {
    const response = await request('http://127.0.0.1:8899/health', { redirect: 'error', signal: AbortSignal.timeout(2500) });
    if (!response.ok) return { state:'unavailable' };
    const data = await response.json();
    if (data?.ok !== true) return { state:'unavailable' };
    return { state:'up', modes: Object.fromEntries(MODES.map((key) => [key, modelName(data.modes?.[key])])),
      fallback: Array.isArray(data.fallback) ? data.fallback.slice(0,8).map(modelName).filter(Boolean) : [] };
  } catch { return { state:'unavailable' }; }
}

export function mediaSendOutcome(error, receipt) {
  if (!error) return receipt?.messageId != null ? 'confirmed' : 'accepted';
  return ['send_unknown','send_failed','limited'].includes(error.mediaOutcome) ? error.mediaOutcome : 'send_failed';
}
export function createMediaTrace(now = Date.now) {
  const rows = [];
  let serial = 0;
  const allowed = { input:['ready','reference','reference_missing'], generation:['ok','failed','skipped'], fallback:['svg'], render:['ok','failed'], send:['confirmed','accepted','send_failed','send_unknown','limited'] };
  return { begin(kind) {
    if (!['fast_draw','svg'].includes(kind)) return () => {};
    const row = { id:++serial, at:now(), kind, steps:[] };
    rows.unshift(row); if (rows.length > 16) rows.pop();
    return (stage,result) => { if (Object.hasOwn(allowed,stage) && allowed[stage].includes(result) && row.steps.length < 10) row.steps.push({stage,result}); };
  }, recent() { return structuredClone(rows); } };
}
