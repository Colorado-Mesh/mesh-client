import type { MeshcoreContactDbRow } from './meshcore/meshcoreHookTypes';
import { getActiveMeshProfileHistoryIdentityId } from './meshProfiles/meshProfileHistoryIdentity';

export interface MeshcoreContactPathDiagnosticRow {
  nodeId: number;
  advName: string | null;
  hopsAway: number | null;
  contactType: number;
  onRadio: number;
  lastAdvert: number | null;
  /** First 12 hex chars of pubkey (prefix only — no full key in exports). */
  pubKeyPrefixHex: string;
  /** Best known path bytes from SQLite path history for this node. Omitted when empty. */
  bestPathBytes?: number[];
  bestPathHopCount: number | null;
}

/** Cap when MeshCore is the active/stored protocol — enough for path triage without dumping the table. */
const MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_ACTIVE = 40;
/** Cap when another protocol is active (MeshCom BLE reports should not ship hundreds of MeshCore rows). */
export const MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_OTHER = 8;

function pubKeyPrefixHexFromRow(row: MeshcoreContactDbRow): string {
  const hex = row.public_key.replace(/\s/g, '').toLowerCase();
  return hex.slice(0, 12);
}

/**
 * Prefer on-radio + recently heard contacts, then cap. Empty `bestPathBytes` are omitted so
 * compact JSON stays small.
 */
export function selectMeshcoreContactPathDiagnostics(
  rows: MeshcoreContactPathDiagnosticRow[],
  opts: { activeProtocolIsMeshcore: boolean },
): MeshcoreContactPathDiagnosticRow[] {
  const cap = opts.activeProtocolIsMeshcore
    ? MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_ACTIVE
    : MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_OTHER;
  const sorted = [...rows].sort((a, b) => {
    if (a.onRadio !== b.onRadio) return b.onRadio - a.onRadio;
    return (b.lastAdvert ?? 0) - (a.lastAdvert ?? 0);
  });
  return sorted.slice(0, cap).map((row) => {
    const { bestPathBytes, ...rest } = row;
    if (!bestPathBytes || bestPathBytes.length === 0) return rest;
    return { ...rest, bestPathBytes };
  });
}

/** Redacted MeshCore contact + path history rows for support bundle / debug snapshot. */
export async function fetchMeshcoreContactPathDiagnostics(opts?: {
  activeProtocolIsMeshcore?: boolean;
}): Promise<MeshcoreContactPathDiagnosticRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (typeof window === 'undefined' || !window.electronAPI?.db?.getMeshcoreContacts) {
    return [];
  }
  try {
    const [contacts, pathRows] = await Promise.all([
      window.electronAPI.db.getMeshcoreContacts(
        getActiveMeshProfileHistoryIdentityId('meshcore'),
      ) as Promise<MeshcoreContactDbRow[]>,
      window.electronAPI.db.getAllMeshcorePathHistory(),
    ]);
    const bestByNode = new Map<
      number,
      { pathBytes: number[]; hopCount: number | null; successCount: number }
    >();
    for (const row of pathRows as {
      node_id: number;
      path_bytes: string;
      hop_count: number;
      success_count: number;
      updated_at: number;
    }[]) {
      let pathBytes: number[] = [];
      try {
        pathBytes = JSON.parse(row.path_bytes) as number[];
      } catch (e: unknown) {
        console.debug('[renderer/lib/meshcoreContactPathDiagnostics] catch:', e);
      }
      const existing = bestByNode.get(row.node_id);
      if (
        !existing ||
        row.success_count > existing.successCount ||
        (row.success_count === existing.successCount &&
          pathBytes.length > existing.pathBytes.length)
      ) {
        bestByNode.set(row.node_id, {
          pathBytes,
          hopCount: row.hop_count,
          successCount: row.success_count,
        });
      }
    }
    const full = contacts.map((row) => {
      const best = bestByNode.get(row.node_id);
      const pathBytes = best?.pathBytes ?? [];
      const base: MeshcoreContactPathDiagnosticRow = {
        nodeId: row.node_id,
        advName: row.adv_name,
        hopsAway: row.hops_away,
        contactType: row.contact_type,
        onRadio: row.on_radio,
        lastAdvert: row.last_advert,
        pubKeyPrefixHex: pubKeyPrefixHexFromRow(row),
        bestPathHopCount: best?.hopCount ?? null,
      };
      if (pathBytes.length > 0) base.bestPathBytes = pathBytes;
      return base;
    });
    return selectMeshcoreContactPathDiagnostics(full, {
      activeProtocolIsMeshcore: opts?.activeProtocolIsMeshcore === true,
    });
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcoreContactPathDiagnostics] catch:', e);

    return [];
  }
}
