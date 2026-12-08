import { create } from 'zustand';

import { getAppSettingsRaw, mergeAppSetting } from '../lib/appSettingsStorage';
import { parseStoredJson } from '../lib/parseStoredJson';

export interface ListInsightsPersisted {
  railVisible: boolean;
  collapsedSections: Record<string, boolean>;
}

const DEFAULTS: ListInsightsPersisted = {
  railVisible: false,
  collapsedSections: {},
};

function loadPersisted(): ListInsightsPersisted {
  const o = parseStoredJson<{ listInsights?: unknown }>(
    getAppSettingsRaw(),
    'listInsightsStore load',
  );
  const raw = o?.listInsights;
  if (!raw || typeof raw !== 'object') return { ...DEFAULTS, collapsedSections: {} };
  const rec = raw as Partial<ListInsightsPersisted>;
  const collapsed =
    rec.collapsedSections && typeof rec.collapsedSections === 'object'
      ? { ...rec.collapsedSections }
      : {};
  return {
    railVisible: typeof rec.railVisible === 'boolean' ? rec.railVisible : DEFAULTS.railVisible,
    collapsedSections: collapsed,
  };
}

function persist(state: ListInsightsPersisted): void {
  mergeAppSetting('listInsights', state, 'listInsightsStore persist');
}

export interface ListInsightsState extends ListInsightsPersisted {
  setRailVisible(visible: boolean): void;
  toggleRail(): void;
  setSectionCollapsed(sectionId: string, collapsed: boolean): void;
  isSectionCollapsed(sectionId: string): boolean;
}

export const useListInsightsStore = create<ListInsightsState>((set, get) => {
  const initial = loadPersisted();
  return {
    ...initial,
    setRailVisible(visible) {
      set({ railVisible: visible });
      persist({ railVisible: visible, collapsedSections: get().collapsedSections });
    },
    toggleRail() {
      const next = !get().railVisible;
      get().setRailVisible(next);
    },
    setSectionCollapsed(sectionId, collapsed) {
      const collapsedSections = { ...get().collapsedSections, [sectionId]: collapsed };
      set({ collapsedSections });
      persist({ railVisible: get().railVisible, collapsedSections });
    },
    isSectionCollapsed(sectionId) {
      return get().collapsedSections[sectionId] ?? false;
    },
  };
});
