/**
 * Connection-id validation shared by every multi-connection MQTT contract (MeshCore chat + feeds,
 * Meshtastic primary + feeds). Each protocol keeps its own constants, role union, and exports; this
 * module owns only the rules that must stay identical across them.
 */

/**
 * Normalize a renderer-supplied connection id. `null` means "not supplied" so callers keep the
 * legacy single-connection behavior distinct from a targeted operation.
 */
export function normalizeOptionalMqttConnectionId(
  value: unknown,
  channel: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${channel}: connectionId must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) throw new Error(`${channel}: connectionId too long`);
  return trimmed;
}

/**
 * Validate a `mqtt:connect` role/id pair. Omitting both keeps the legacy default connection; a
 * feed must never target the default slot and the default role must never target a feed id. The
 * default role name doubles as its connection id (`chat`, `primary`).
 */
export function resolveMqttConnectTarget<D extends string>(
  value: unknown,
  role: unknown,
  spec: { defaultId: D; defaultRole: D; maxLength: number },
): { connectionId: string; role: D | 'feed' } {
  const connectionId =
    normalizeOptionalMqttConnectionId(value, 'mqtt:connect', spec.maxLength) ?? spec.defaultId;
  const resolvedRole: D | 'feed' = role === 'feed' ? 'feed' : spec.defaultRole;
  if (resolvedRole === 'feed' && connectionId === spec.defaultId) {
    throw new Error(`mqtt:connect: role 'feed' requires a non-${spec.defaultRole} connectionId`);
  }
  if (resolvedRole === spec.defaultRole && connectionId !== spec.defaultId) {
    throw new Error(
      `mqtt:connect: role '${spec.defaultRole}' requires the ${spec.defaultRole} connectionId`,
    );
  }
  return { connectionId, role: resolvedRole };
}
