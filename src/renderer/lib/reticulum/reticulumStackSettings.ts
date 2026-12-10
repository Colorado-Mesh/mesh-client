/** Default stack-level identity re-announce interval (1 hour); mirrors sidecar `DEFAULT_ANNOUNCE_INTERVAL_SEC`. */
export const DEFAULT_ANNOUNCE_INTERVAL_SEC = 3600;

/** Upstream rsReticulum / Python default discovery stamp gate. */
export const DEFAULT_REQUIRED_DISCOVERY_VALUE = 16;

export interface ReticulumStackSettingsPayload {
  enable_transport: boolean;
  share_instance: boolean;
  loglevel: number;
  announce_interval_sec: number;
  autoconnect_discovered_interfaces: number;
  required_discovery_value: number;
  interface_discovery_sources: string;
  network_identity: string;
  /** Non-standard mesh-client policy; true when the sidecar omits the key. */
  slow_rf_announce_filter: boolean;
  /** Opt-in auto-connect for non-Python / unverified Backbone announces (rsRNS). */
  autoconnect_unverified_implementations: boolean;
  /** Network stamps (Reticulum 1.6.0); off when the sidecar omits the key. */
  enable_stamping: boolean;
  /** Reject announces without valid network stamps; off when absent. */
  enforce_stamps: boolean;
  /** Link MTU discovery; on when the sidecar omits the key. */
  link_mtu_discovery: boolean;
  /** Duplicate-packet hashlist cap; 0 keeps the upstream default (1,000,000). */
  hashlist_maxsize: number;
}

/** Coerce announce interval from stack settings JSON; preserves explicit `0`. */
export function coerceAnnounceIntervalSec(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n !== 0 ? n : DEFAULT_ANNOUNCE_INTERVAL_SEC;
}

export function clampAutoconnectDiscoveredInterfaces(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(32, Math.round(value));
}

/** Discovery stamp values may be fractional upstream (e.g. 15.8), so no integer rounding. */
export function clampRequiredDiscoveryValue(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_REQUIRED_DISCOVERY_VALUE;
  }
  return Math.min(100, Math.max(0, value));
}

/** Validate comma/whitespace-separated 32-hex discovery source hashes. */
export function validateInterfaceDiscoverySources(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  for (const part of trimmed.split(/[,\s]+/)) {
    if (!part) continue;
    if (part.length !== 32 || !/^[0-9a-fA-F]+$/.test(part)) {
      return 'invalid';
    }
  }
  return null;
}

/** Parse stack settings with defaults used by RMAP and announce apply paths. */
export function parseReticulumStackSettingsPayload(raw: unknown): ReticulumStackSettingsPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enable_transport: Boolean(obj.enable_transport),
    share_instance: Boolean(obj.share_instance),
    loglevel: typeof obj.loglevel === 'number' ? obj.loglevel : Number(obj.loglevel) || 4,
    announce_interval_sec: coerceAnnounceIntervalSec(obj.announce_interval_sec),
    autoconnect_discovered_interfaces: clampAutoconnectDiscoveredInterfaces(
      typeof obj.autoconnect_discovered_interfaces === 'number'
        ? obj.autoconnect_discovered_interfaces
        : Number(obj.autoconnect_discovered_interfaces) || 0,
    ),
    required_discovery_value: clampRequiredDiscoveryValue(
      typeof obj.required_discovery_value === 'number'
        ? obj.required_discovery_value
        : Number(obj.required_discovery_value) || DEFAULT_REQUIRED_DISCOVERY_VALUE,
    ),
    interface_discovery_sources:
      typeof obj.interface_discovery_sources === 'string' ? obj.interface_discovery_sources : '',
    network_identity: typeof obj.network_identity === 'string' ? obj.network_identity : '',
    // Default on: older sidecars omit the key entirely.
    slow_rf_announce_filter:
      obj.slow_rf_announce_filter === undefined ? true : Boolean(obj.slow_rf_announce_filter),
    autoconnect_unverified_implementations: Boolean(obj.autoconnect_unverified_implementations),
    // Default on: Reticulum 1.6.1+ stamps announces/path requests and 1.6.2
    // transport nodes enforce stamps. Older sidecars omit the key entirely.
    enable_stamping: obj.enable_stamping === undefined ? true : Boolean(obj.enable_stamping),
    enforce_stamps: Boolean(obj.enforce_stamps),
    link_mtu_discovery:
      obj.link_mtu_discovery === undefined ? true : Boolean(obj.link_mtu_discovery),
    hashlist_maxsize: clampHashlistMaxsize(
      typeof obj.hashlist_maxsize === 'number'
        ? obj.hashlist_maxsize
        : Number(obj.hashlist_maxsize) || 0,
    ),
  };
}

/** Duplicate-packet hashlist cap: 0 = upstream default; otherwise 1k–50M. */
export function clampHashlistMaxsize(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(50_000_000, Math.max(1_000, Math.round(value)));
}

export type ReticulumStackSettingsPatch = Partial<ReticulumStackSettingsPayload>;

/** PUT only changed stack-settings fields; sidecar merges omitted keys atomically. */
export async function patchReticulumStackSettings(
  patch: ReticulumStackSettingsPatch,
): Promise<{ ok?: boolean; error?: string }> {
  const body: Record<string, unknown> = {};
  if (patch.enable_transport !== undefined) body.enable_transport = patch.enable_transport;
  if (patch.share_instance !== undefined) body.share_instance = patch.share_instance;
  if (patch.loglevel !== undefined) body.loglevel = patch.loglevel;
  if (patch.announce_interval_sec !== undefined) {
    body.announce_interval_sec = patch.announce_interval_sec;
  }
  if (patch.autoconnect_discovered_interfaces !== undefined) {
    body.autoconnect_discovered_interfaces = patch.autoconnect_discovered_interfaces;
  }
  if (patch.required_discovery_value !== undefined) {
    body.required_discovery_value = patch.required_discovery_value;
  }
  if (patch.interface_discovery_sources !== undefined) {
    body.interface_discovery_sources = patch.interface_discovery_sources;
  }
  if (patch.network_identity !== undefined) body.network_identity = patch.network_identity;
  if (patch.slow_rf_announce_filter !== undefined) {
    body.slow_rf_announce_filter = patch.slow_rf_announce_filter;
  }
  if (patch.autoconnect_unverified_implementations !== undefined) {
    body.autoconnect_unverified_implementations = patch.autoconnect_unverified_implementations;
  }
  if (patch.enable_stamping !== undefined) body.enable_stamping = patch.enable_stamping;
  if (patch.enforce_stamps !== undefined) body.enforce_stamps = patch.enforce_stamps;
  if (patch.link_mtu_discovery !== undefined) body.link_mtu_discovery = patch.link_mtu_discovery;
  if (patch.hashlist_maxsize !== undefined) {
    body.hashlist_maxsize = clampHashlistMaxsize(patch.hashlist_maxsize);
  }
  return (await window.electronAPI.reticulum.proxyPut('/api/v1/stack/settings', body)) as {
    ok?: boolean;
    error?: string;
  };
}
