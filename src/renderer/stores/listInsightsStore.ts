import { create } from 'zustand';

import { getAppSettingsRaw, mergeAppSetting } from '../lib/appSettingsStorage';
import { parseStoredJson } from '../lib/parseStoredJson';

export interface ListInsightsPersisted {
  railVisible: boolean;
  collapsedSections: Record<string, boolean>;
  /**
   * 3+: recover installs stuck with charts hidden after the sheet-backdrop dismiss bug (v2 could
   * persist `false` after a node click). Earlier: v2 flipped the default on; v1 could persist
   * `false` when any PersistedCollapsible section was toggled.
   */
  defaultsVersion: number;
}

const CURRENT_DEFAULTS_VERSION = 3;

const DEFAULTS: ListInsightsPersisted = {
  // On by default so Nodes/Contacts charts are discoverable; users can hide via Show/Hide charts.
  railVisible: true,
  collapsedSections: {},
  defaultsVersion: CURRENT_DEFAULTS_VERSION,
};

function loadPersisted(): { state: ListInsightsPersisted; migrated: boolean } {
  const o = parseStoredJson<{ listInsights?: unknown }>(
    getAppSettingsRaw(),
    'listInsightsStore load',
  );
  const raw = o?.listInsights;
  if (!raw || typeof raw !== 'object') {
    return { state: { ...DEFAULTS, collapsedSections: {} }, migrated: false };
  }
  const rec = raw as Partial<ListInsightsPersisted>;
  const collapsed =
    rec.collapsedSections && typeof rec.collapsedSections === 'object'
      ? { ...rec.collapsedSections }
      : {};
  const storedVersion = typeof rec.defaultsVersion === 'number' ? rec.defaultsVersion : 0;
  const needsMigration = storedVersion < CURRENT_DEFAULTS_VERSION;
  const railVisible = needsMigration
    ? true
    : typeof rec.railVisible === 'boolean'
      ? rec.railVisible
      : DEFAULTS.railVisible;
  return {
    state: {
      railVisible,
      collapsedSections: collapsed,
      defaultsVersion: CURRENT_DEFAULTS_VERSION,
    },
    migrated: needsMigration,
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
  const { state: initial, migrated } = loadPersisted();
  if (migrated) persist(initial);
  return {
    ...initial,
    setRailVisible(visible) {
      set({ railVisible: visible });
      persist({
        railVisible: visible,
        collapsedSections: get().collapsedSections,
        defaultsVersion: CURRENT_DEFAULTS_VERSION,
      });
    },
    toggleRail() {
      const next = !get().railVisible;
      get().setRailVisible(next);
    },
    setSectionCollapsed(sectionId, collapsed) {
      const collapsedSections = { ...get().collapsedSections, [sectionId]: collapsed };
      set({ collapsedSections });
      persist({
        railVisible: get().railVisible,
        collapsedSections,
        defaultsVersion: CURRENT_DEFAULTS_VERSION,
      });
    },
    isSectionCollapsed(sectionId) {
      return get().collapsedSections[sectionId] ?? false;
    },
  };
});
