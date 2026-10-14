// A catalog is a projection of the authenticated backend, never a static seed.
export function createGovernedCatalog({ endpoint, field, request = fetch }) {
  let state = { items: [], status: "loading" };
  let sequence = 0;
  let active = true;
  let controller;
  const listeners = new Set();
  const emit = next => { state = next; for (const listener of listeners) listener(); };
  function cancel() { sequence++; controller?.abort(); }
  async function refresh() {
    if (!active) return;
    cancel();
    const current = sequence;
    controller = new AbortController();
    emit({ ...state, status: state.items.length ? "refreshing" : "loading" });
    try {
      const response = await request(endpoint, { credentials: "include", signal: controller.signal });
      if (current !== sequence) return;
      if (response.status === 401 || response.status === 403) {
        emit({ items: [], status: "denied" });
        return;
      }
      const data = await response.json();
      if (current !== sequence) return;
      if (!response.ok || data.ok !== true || !Array.isArray(data[field])) throw new Error("catalog_unavailable");
      emit({ items: data[field], status: "ready" });
    } catch {
      if (current === sequence) emit({ ...state, status: state.items.length ? "stale" : "error" });
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    refresh, cancel,
    activate() { active = true; },
    dispose() { active = false; cancel(); },
  };
}
