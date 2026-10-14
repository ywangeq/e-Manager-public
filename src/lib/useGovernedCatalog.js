import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createGovernedCatalog } from "./governedCatalog";

export function useGovernedCatalog(session, endpoint, field) {
  // A new authenticated session owns a fresh projection and cancels old reads.
  const catalog = useMemo(() => createGovernedCatalog({ endpoint, field }), [session, endpoint, field]);
  const state = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot);
  useEffect(() => { catalog.activate(); catalog.refresh(); return catalog.dispose; }, [catalog]);
  return { ...state, refresh: catalog.refresh };
}
