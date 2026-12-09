import { create } from 'zustand';

import type { AlertSectorShape } from '@/renderer/lib/map/alertSectorGeometry';
import type { AlertSectorAlert } from '@/renderer/lib/map/alertSectorWatcher';
import { ALERT_SECTOR_WATCH_NODE_CAP } from '@/renderer/lib/map/defaultAlertSectorNodeIds';
import type { MeshProtocol } from '@/shared/meshProtocol';

const ALERT_SECTOR_MAX_COUNT = 32;
const ALERT_SECTOR_LOG_MAX = 500;

function cappedSectorNodeIds(nodeIds: readonly number[]): number[] {
  return nodeIds.length <= ALERT_SECTOR_WATCH_NODE_CAP
    ? [...nodeIds]
    : nodeIds.slice(0, ALERT_SECTOR_WATCH_NODE_CAP);
}

export interface AlertSector {
  id: string;
  name: string;
  shape: AlertSectorShape;
  nodeIds: number[];
  muted: boolean;
  visible: boolean;
  /** Protocol that owns this sector so cross-protocol map shells do not share sectors. */
  protocol?: MeshProtocol;
}

/** True when a sector belongs to `protocol` (unscoped legacy/test sectors match any protocol). */
export function alertSectorMatchesProtocol(
  sector: Pick<AlertSector, 'protocol'>,
  protocol?: MeshProtocol,
): boolean {
  return protocol === undefined || sector.protocol === undefined || sector.protocol === protocol;
}

export interface AlertSectorState {
  sectors: AlertSector[];
  log: AlertSectorAlert[];
  drawActive: boolean;
  addSector: (
    sector: Omit<AlertSector, 'id' | 'muted' | 'visible'> &
      Partial<Pick<AlertSector, 'id' | 'muted' | 'visible'>>,
  ) =>
    | {
        ok: true;
        id: string;
      }
    | { ok: false; code: 'cap' };
  removeSector: (id: string) => void;
  setMuted: (id: string, muted: boolean) => void;
  setVisible: (id: string, visible: boolean) => void;
  setNodeIds: (id: string, nodeIds: number[]) => void;
  appendLog: (alerts: readonly AlertSectorAlert[]) => void;
  clearLog: () => void;
  setDrawActive: (active: boolean) => void;
  exportLogJson: () => string;
  exportLogCsv: () => string;
}

function newId(): string {
  return `sector-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const useAlertSectorStore = create<AlertSectorState>((set, get) => ({
  sectors: [],
  log: [],
  drawActive: false,
  addSector: (partial) => {
    const state = get();
    if (state.sectors.length >= ALERT_SECTOR_MAX_COUNT)
      return { ok: false as const, code: 'cap' as const };
    const id = partial.id ?? newId();
    const sector: AlertSector = {
      id,
      name: partial.name,
      shape: partial.shape,
      nodeIds: cappedSectorNodeIds(partial.nodeIds),
      muted: partial.muted ?? false,
      visible: partial.visible ?? true,
      ...(partial.protocol !== undefined ? { protocol: partial.protocol } : {}),
    };
    set({ sectors: [...state.sectors, sector] });
    return { ok: true as const, id };
  },
  removeSector: (id) => {
    set((s) => ({ sectors: s.sectors.filter((x) => x.id !== id) }));
  },
  setMuted: (id, muted) => {
    set((s) => ({
      sectors: s.sectors.map((x) => (x.id === id ? { ...x, muted } : x)),
    }));
  },
  setVisible: (id, visible) => {
    set((s) => ({
      sectors: s.sectors.map((x) => (x.id === id ? { ...x, visible } : x)),
    }));
  },
  setNodeIds: (id, nodeIds) => {
    set((s) => ({
      sectors: s.sectors.map((x) =>
        x.id === id ? { ...x, nodeIds: cappedSectorNodeIds(nodeIds) } : x,
      ),
    }));
  },
  appendLog: (alerts) => {
    if (alerts.length === 0) return;
    set((s) => {
      const log = [...s.log, ...alerts];
      return {
        log: log.length > ALERT_SECTOR_LOG_MAX ? log.slice(log.length - ALERT_SECTOR_LOG_MAX) : log,
      };
    });
  },
  clearLog: () => {
    set({ log: [] });
  },
  setDrawActive: (drawActive) => {
    set({ drawActive });
  },
  exportLogJson: () => JSON.stringify(get().log, null, 2),
  exportLogCsv: () => {
    const header = 'at,sectorId,nodeId,kind';
    const lines = get().log.map((e) => `${e.at},${e.sectorId},${e.nodeId},${e.kind}`);
    return [header, ...lines].join('\n');
  },
}));
