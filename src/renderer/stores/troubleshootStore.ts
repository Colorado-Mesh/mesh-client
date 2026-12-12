import { create } from 'zustand';

import type { MeshProtocol } from '@/shared/meshProtocol';

import type { TroubleshootTab } from '../lib/openTroubleshootRequest';

interface TroubleshootState {
  open: boolean;
  tab: TroubleshootTab;
  focusTopicId: string | null;
  protocol: MeshProtocol | null;
  openTroubleshoot: (opts?: {
    topicId?: string;
    tab?: TroubleshootTab;
    protocol?: MeshProtocol;
  }) => void;
  closeTroubleshoot: () => void;
}

export const useTroubleshootStore = create<TroubleshootState>()((set) => ({
  open: false,
  tab: 'now',
  focusTopicId: null,
  protocol: null,
  openTroubleshoot: (opts) => {
    set({
      open: true,
      tab: opts?.tab ?? (opts?.topicId ? 'browse' : 'now'),
      focusTopicId: opts?.topicId ?? null,
      protocol: opts?.protocol ?? null,
    });
  },
  closeTroubleshoot: () => {
    set({ open: false, focusTopicId: null });
  },
}));
