/**
 * Session-scoped hub keys whose cached nicks were already loaded from SQLite.
 * Kept separate from `rrcNickCacheHydrate` / `rrcSessionStore` to avoid an import cycle
 * when session teardown or cache eviction invalidates hydration markers.
 */
const hydratedNickHubs = new Set<string>();
const pendingNickHydrations = new Map<string, symbol>();

export function resetRrcNickHydrationForTests(): void {
  hydratedNickHubs.clear();
  pendingNickHydrations.clear();
}

/** Claim one hub's load; returns a request token or null if loaded/in flight. */
export function beginHydratedRrcHubNicks(hub: string): symbol | null {
  if (hydratedNickHubs.has(hub) || pendingNickHydrations.has(hub)) return null;
  const token = Symbol(hub);
  pendingNickHydrations.set(hub, token);
  return token;
}

export function isHydratedRrcHubNicksPending(hub: string, token: symbol): boolean {
  return Object.is(pendingNickHydrations.get(hub), token);
}

/** Mark a successful load complete only if this request still owns the hub. */
export function completeHydratedRrcHubNicks(hub: string, token: symbol): void {
  if (!Object.is(pendingNickHydrations.get(hub), token)) return;
  pendingNickHydrations.delete(hub);
  hydratedNickHubs.add(hub);
}

/** Release a failed load only if this request still owns the hub. */
export function failHydratedRrcHubNicks(hub: string, token: symbol): void {
  if (!Object.is(pendingNickHydrations.get(hub), token)) return;
  pendingNickHydrations.delete(hub);
}

export function unmarkHydratedRrcHubNicks(hub: string): void {
  hydratedNickHubs.delete(hub);
  pendingNickHydrations.delete(hub);
}

export function clearHydratedRrcHubNicks(): void {
  hydratedNickHubs.clear();
  pendingNickHydrations.clear();
}
