/**
 * MeshCom weather wire units and position-comment tags.
 * BLE `WSPD` / `WGST` are km/h; the shared environment model stores m/s.
 * On-air `/S=` is the UV index (firmware `pos_uv_tag.h`); the tag is omitted when there is no reading.
 */

const MESHCOM_KMH_PER_MS = 3.6;

/** Convert a MeshCom wind reading from km/h to m/s. */
export function meshcomWindKmhToMs(kmh: number): number {
  return kmh / MESHCOM_KMH_PER_MS;
}

/**
 * UV index from a MeshCom APRS position comment (`/S=3.2`).
 * A missing tag stays undefined. `0` is a real reading.
 */
export function meshcomUvIndexFromAprsComment(comment: string | undefined): number | undefined {
  if (comment == null || comment.length === 0) return undefined;
  const at = comment.indexOf('/S=');
  if (at < 0) return undefined;
  const value = Number.parseFloat(comment.slice(at + 3));
  if (!Number.isFinite(value) || value < 0) return undefined;
  return value;
}
