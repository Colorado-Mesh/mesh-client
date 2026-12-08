export interface WardriveSourceInput {
  label: string;
  rfCount?: number | null;
  mqttCount?: number | null;
}

export interface WardriveSourceRow {
  label: string;
  rf: number;
  mqtt: number;
}

/** Sessions drawn on the RF vs MQTT chart. */
const WARDRIVE_SOURCE_BAR_LIMIT = 8;

function count(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * RF and MQTT packet counts per session, in caller order.
 * Sessions with neither count are omitted.
 */
export function wardriveRfMqttRows(
  sessions: readonly WardriveSourceInput[],
  limit: number = WARDRIVE_SOURCE_BAR_LIMIT,
): WardriveSourceRow[] {
  const cap = Math.max(0, limit);
  const rows: WardriveSourceRow[] = [];
  for (const session of sessions) {
    if (rows.length >= cap) break;
    const label = session.label.trim();
    if (!label) continue;
    const rf = count(session.rfCount);
    const mqtt = count(session.mqttCount);
    if (rf + mqtt <= 0) continue;
    rows.push({ label, rf, mqtt });
  }
  return rows;
}
