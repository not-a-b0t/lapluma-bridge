// A text-reply preference can reorder only entries the existing resolver selected.
export function fastTextRouteView(chain, preference, protectedRoute = false) {
  const configured = chain.map((entry, index) => ({ slot: index, model: String(entry.model) }));
  const indexes = !protectedRoute && Array.isArray(preference) ? preference : [];
  const valid = indexes.length === configured.length && new Set(indexes).size === configured.length && indexes.every(i => Number.isInteger(i) && i >= 0 && i < configured.length);
  return { configured, order: valid ? [...indexes] : configured.map(x => x.slot) };
}
export function applyFastTextPreference(chain, policy, protectedRoute = false) {
  if (protectedRoute || !policy || !Array.isArray(policy.models) || policy.models.length !== chain.length || !chain.every((entry,i)=>entry.model===policy.models[i])) return chain;
  const {order} = fastTextRouteView(chain, policy.order);
  return order.map(i=>chain[i]);
}
