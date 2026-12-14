/**
 * Session-scoped hub keys whose cached nicks were already loaded from SQLite.
 * Kept separate from `rrcNickCacheHydrate` / `rrcSessionStore` to avoid an import cycle
 * when session teardown or cache eviction invalidates hydration markers.
 */
const hydratedNickHubs = new Set<string>();

export function resetRrcNickHydrationForTests(): void {
  hydratedNickHubs.clear();
}

export function hasHydratedRrcHubNicks(hub: string): boolean {
  return hydratedNickHubs.has(hub);
}

export function markHydratedRrcHubNicks(hub: string): void {
  hydratedNickHubs.add(hub);
}

export function unmarkHydratedRrcHubNicks(hub: string): void {
  hydratedNickHubs.delete(hub);
}

export function clearHydratedRrcHubNicks(): void {
  hydratedNickHubs.clear();
}
