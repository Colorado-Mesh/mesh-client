import { create } from 'zustand';

export interface ReticulumStampActivityEntry {
  id: number;
  source: 'reticulum' | 'lxmf';
  category: string;
  phase: string;
  destinationHash?: string;
  cost?: number;
  value?: number;
  elapsedMs?: number;
  announced?: boolean;
  pathResponse?: boolean;
  workKind?: string;
  workId?: string;
}

export interface ReticulumStampActivityState {
  active: Record<string, ReticulumStampActivityEntry>;
  recent: ReticulumStampActivityEntry[];
  apply: (raw: unknown) => void;
  applySnapshot: (rawEntries: readonly unknown[]) => void;
  clear: () => void;
}

const MAX_RECENT = 50;
let sequence = 0;

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function activeKey(entry: ReticulumStampActivityEntry): string {
  if (entry.source === 'lxmf') return `lxmf:${entry.workKind ?? '?'}:${entry.workId ?? '?'}`;
  return `reticulum:${entry.category}:${entry.destinationHash ?? '?'}${entry.category === 'announce' ? `:${entry.pathResponse ? 'path' : 'announce'}` : ''}`;
}

function parseEntry(raw: unknown): ReticulumStampActivityEntry | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const source = r.source === 'lxmf' ? 'lxmf' : r.source === 'reticulum' ? 'reticulum' : null;
  if (!source) return null;
  const phase = typeof r.phase === 'string' ? r.phase : 'unknown';
  const category = typeof r.category === 'string' ? r.category : 'unknown';
  const work = r.work && typeof r.work === 'object' ? (r.work as Record<string, unknown>) : null;
  sequence += 1;
  return {
    id: sequence,
    source,
    category,
    phase,
    destinationHash: typeof r.destination_hash === 'string' ? r.destination_hash : undefined,
    cost: asNumber(r.cost),
    value: asNumber(r.stamp_value ?? r.value),
    elapsedMs: asNumber(r.elapsed_ms),
    announced: typeof r.announced === 'boolean' ? r.announced : undefined,
    pathResponse: typeof r.path_response === 'boolean' ? r.path_response : undefined,
    workKind: typeof work?.kind === 'string' ? work.kind : undefined,
    workId: typeof work?.id === 'string' ? work.id : undefined,
  };
}

function withoutKey(
  active: Record<string, ReticulumStampActivityEntry>,
  key: string,
): Record<string, ReticulumStampActivityEntry> {
  const next: Record<string, ReticulumStampActivityEntry> = {};
  for (const [activeId, activeEntry] of Object.entries(active)) {
    if (activeId !== key) next[activeId] = activeEntry;
  }
  return next;
}

function isActivePhase(phase: string): boolean {
  return phase === 'started' || phase === 'held';
}

export const useReticulumStampActivityStore = create<ReticulumStampActivityState>((set) => ({
  active: {},
  recent: [],
  apply: (raw) => {
    set((state) => {
      const entry = parseEntry(raw);
      if (!entry) return state;
      const key = activeKey(entry);
      const active = isActivePhase(entry.phase)
        ? { ...state.active, [key]: entry }
        : withoutKey(state.active, key);
      const recent = isActivePhase(entry.phase)
        ? state.recent
        : [entry, ...state.recent].slice(0, MAX_RECENT);
      return { active, recent };
    });
  },
  applySnapshot: (rawEntries) => {
    set((state) => {
      if (state.recent.length > 0 || Object.keys(state.active).length > 0) return state;
      let active: Record<string, ReticulumStampActivityEntry> = {};
      let recent: ReticulumStampActivityEntry[] = [];
      for (const raw of rawEntries) {
        const entry = parseEntry(raw);
        if (!entry) continue;
        const key = activeKey(entry);
        if (isActivePhase(entry.phase)) {
          Object.assign(active, { [key]: entry });
        } else {
          active = withoutKey(active, key);
          recent = [entry, ...recent].slice(0, MAX_RECENT);
        }
      }
      return { active, recent };
    });
  },
  clear: () => ({ active: {}, recent: [] }),
}));

export function resetReticulumStampActivityStoreForTests(): void {
  sequence = 0;
  useReticulumStampActivityStore.setState({ active: {}, recent: [] });
}
