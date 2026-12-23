import { sanitizeLogMessage } from '@/main/sanitize-log-message';

import {
  classifyReticulumLocalInterface,
  isReticulumInterfaceOnlineStatus,
  isReticulumRemoteInterfaceType,
  type ReticulumLocalInterfaceHealth,
  type ReticulumLocalInterfaceInput,
  reticulumLocalOfflineDisplayKind,
} from './reticulumLocalInterfaceHealth';

const healthSnapshot = new Map<string, ReticulumLocalInterfaceHealth | null>();
const remoteOnlineSnapshot = new Map<string, boolean>();

function sanitizeField(value: string | null | undefined): string {
  return sanitizeLogMessage(value?.trim() || '—');
}

function formatInterfaceFields(iface: ReticulumLocalInterfaceInput): string {
  const port = iface.serial_port?.trim();
  const parts = [
    `id=${sanitizeField(iface.id)}`,
    `name=${sanitizeField(iface.name)}`,
    `type=${sanitizeField(iface.type)}`,
    `status=${sanitizeField(iface.status)}`,
  ];
  if (port) {
    parts.push(`port=${sanitizeField(port)}`);
  }
  return parts.join(' ');
}

function logHealthTransition(
  iface: ReticulumLocalInterfaceInput,
  health: ReticulumLocalInterfaceHealth,
  prev: ReticulumLocalInterfaceHealth | null | undefined,
): void {
  if (health === 'online') {
    if (prev != null && prev !== 'online') {
      console.debug(`[useReticulumRuntime] local interface online ${formatInterfaceFields(iface)}`);
    }
    return;
  }
  if (health === 'disabled' || health === null) {
    return;
  }
  if (health === 'stale_port') {
    console.warn(
      `mcL1037 [useReticulumRuntime] local interface stale port ${formatInterfaceFields(iface)}`,
    );
    return;
  }
  const transport = reticulumLocalOfflineDisplayKind(iface);
  console.warn(
    `mcL1038 [useReticulumRuntime] local interface offline ${formatInterfaceFields(iface)} transport=${transport}`,
  );
}

/** Emit debug-log lines when local interface health changes (deduped per interface id).
 * Returns display names that newly transitioned to online, for clearing sidecar issue latches.
 */
export function logReticulumLocalInterfaceHealthChanges(
  interfaces: readonly ReticulumLocalInterfaceInput[],
  osSerialPorts: readonly string[],
): string[] {
  const newlyOnlineNames: string[] = [];
  const seenIds = new Set<string>();
  for (const iface of interfaces) {
    seenIds.add(iface.id);
    const health = classifyReticulumLocalInterface(iface, osSerialPorts);
    const prev = healthSnapshot.get(iface.id);
    if (prev === health) {
      continue;
    }
    healthSnapshot.set(iface.id, health);
    logHealthTransition(iface, health, prev);
    // Report an online observation even on the first poll (no prior health entry), so main can
    // clear latches left from before this renderer attached. Repeated online polls are skipped
    // by the `prev === health` guard above, keeping log suppression and cleanup independent.
    if (health === 'online' && iface.name.trim()) {
      newlyOnlineNames.push(iface.name.trim());
    }
  }
  for (const id of healthSnapshot.keys()) {
    if (!seenIds.has(id)) {
      healthSnapshot.delete(id);
    }
  }
  const seenRemoteIds = new Set<string>();
  for (const iface of interfaces) {
    if (!isReticulumRemoteInterfaceType(iface.type)) continue;
    seenRemoteIds.add(iface.id);
    const online = iface.enabled && isReticulumInterfaceOnlineStatus(iface.status);
    const prev = remoteOnlineSnapshot.get(iface.id);
    if (prev === online) continue;
    remoteOnlineSnapshot.set(iface.id, online);
    if (online && iface.name.trim()) {
      newlyOnlineNames.push(iface.name.trim());
    }
  }
  for (const id of remoteOnlineSnapshot.keys()) {
    if (!seenRemoteIds.has(id)) {
      remoteOnlineSnapshot.delete(id);
    }
  }
  return [...new Set(newlyOnlineNames)];
}

export function formatReticulumInterfaceStateEvent(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    return 'payload=invalid';
  }
  const p = payload as Record<string, unknown>;
  const action = typeof p.action === 'string' ? sanitizeField(p.action) : 'unknown';
  const id =
    typeof p.interface_id === 'string'
      ? sanitizeField(p.interface_id)
      : typeof p.id === 'string'
        ? sanitizeField(p.id)
        : '—';
  const error = typeof p.error === 'string' ? sanitizeField(p.error) : '';
  return error.length > 0
    ? `action=${action} id=${id} error=${error}`
    : `action=${action} id=${id}`;
}

/** Log sidecar `interface.state` websocket events (warn on failures). */
export function logReticulumInterfaceStateEvent(payload: unknown): void {
  const detail = formatReticulumInterfaceStateEvent(payload);
  const action =
    payload &&
    typeof payload === 'object' &&
    typeof (payload as { action?: unknown }).action === 'string'
      ? (payload as { action: string }).action
      : '';
  if (action === 'ble_peer_failed') {
    console.warn(`mcL1039 [useReticulumRuntime] interface.state ${detail}`);
    return;
  }
  console.debug(`[useReticulumRuntime] interface.state ${detail}`);
}

/** Test-only reset of dedupe snapshot. */
export function resetReticulumLocalInterfaceHealthSnapshotForTests(): void {
  healthSnapshot.clear();
  remoteOnlineSnapshot.clear();
}
