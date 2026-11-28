# Wardrive sessions (WS6 / #405)

Record a **wardrive session** while mobile: GPS track points, sniffer packet tags tied to your position, and export to GPX / GeoJSON / CSV / ZIP.

## Map tool

On the **Map** panel, open **Wardrive** (orange car control, below Site plan). Start a session with an optional label; stop when finished. Toggle **Show GPS track** to draw the polyline on the map.

While a session is active, Mesh Client appends:

- **Track points** from your resolved GPS / position (about every 5 seconds).
- **Packet tags** from the Sniffer log for the active identity (RF vs MQTT counts in the session summary).

Sessions are scoped by `identity_id` (schema v57 `wardrive_*` tables).

## Export

Ended sessions expose **Export** in the list (ZIP bundles GPX, GeoJSON, and CSV). IPC: `wardrive:export` with format `gpx` | `geojson` | `csv` | `zip`.

## IPC

Channel literals live in [`hobbyistGapsContracts.ts`](../../src/shared/hobbyistGapsContracts.ts) (`WARDRIVE_IPC`).
