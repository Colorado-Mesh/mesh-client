import { create } from 'zustand';

import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';
import type { WardriveTrackPoint } from '@/shared/wardriveTypes';

interface WardriveState {
  activeSession: WardriveSessionSummary | null;
  trackPoints: WardriveTrackPoint[];
  showTrack: boolean;
  sessions: WardriveSessionSummary[];
  previewSessionId: string | null;
  setActiveSession: (session: WardriveSessionSummary | null) => void;
  setTrackPoints: (points: WardriveTrackPoint[]) => void;
  setShowTrack: (show: boolean) => void;
  setSessions: (sessions: WardriveSessionSummary[]) => void;
  setPreviewSessionId: (id: string | null) => void;
}

export const useWardriveStore = create<WardriveState>((set) => ({
  activeSession: null,
  trackPoints: [],
  showTrack: true,
  sessions: [],
  previewSessionId: null,
  setActiveSession: (session) => {
    set({ activeSession: session });
  },
  setTrackPoints: (points) => {
    set({ trackPoints: points });
  },
  setShowTrack: (show) => {
    set({ showTrack: show });
  },
  setSessions: (sessions) => {
    set({ sessions });
  },
  setPreviewSessionId: (id) => {
    set({ previewSessionId: id });
  },
}));
