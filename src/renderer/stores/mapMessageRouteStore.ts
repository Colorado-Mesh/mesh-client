import { create } from 'zustand';

import type {
  ChatMessageRouteMapStep,
  ChatMessageRouteMapView,
} from '@/renderer/lib/chatMessageRouteView';
import type { IdentityId, MeshProtocol } from '@/renderer/lib/types';

interface MapMessageRoute {
  id: number;
  steps: ChatMessageRouteMapStep[];
  protocol: MeshProtocol;
  identityId: IdentityId | null;
}

interface MapMessageRouteState {
  route: MapMessageRoute | null;
  setRoute: (
    view: ChatMessageRouteMapView,
    scope: { protocol: MeshProtocol; identityId: IdentityId | null },
  ) => void;
  clear: () => void;
}

let nextRouteId = 1;

/** Session-only message route selected from Chat → Show route on map. */
export const useMapMessageRouteStore = create<MapMessageRouteState>()((set) => ({
  route: null,
  setRoute: (view, scope) => {
    if (view.kind !== 'route') {
      set({ route: null });
      return;
    }
    set({
      route: {
        id: nextRouteId++,
        steps: view.steps,
        protocol: scope.protocol,
        identityId: scope.identityId,
      },
    });
  },
  clear: () => {
    set({ route: null });
  },
}));
