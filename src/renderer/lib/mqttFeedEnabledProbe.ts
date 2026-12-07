import { parseStoredJson } from './parseStoredJson';

/**
 * Startup-gate probe shared by the per-protocol feed flags: true when the stored feeds document has
 * at least one enabled feed. Lives apart from the feed modules so the App chunk does not import
 * them. Returns false for a missing/corrupt document.
 */
export function hasEnabledMqttFeedInStorage(storageKey: string, tag: string): boolean {
  const parsed = parseStoredJson<{ feeds?: unknown }>(localStorage.getItem(storageKey), tag);
  if (!parsed || !Array.isArray(parsed.feeds)) return false;
  return parsed.feeds.some(
    (feed) =>
      feed !== null && typeof feed === 'object' && (feed as { enabled?: unknown }).enabled === true,
  );
}
