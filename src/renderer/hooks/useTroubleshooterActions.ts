import { useMemo } from 'react';

import type { MeshProtocol } from '@/shared/meshProtocol';

import {
  mergeTroubleshooterActions,
  type TroubleshooterActionHandlers,
  useTroubleshooterActionsStore,
} from '../lib/connectionTroubleshooterActions';

/** Handlers the troubleshooter can call for this protocol tab. Stable until a handler changes. */
export function useTroubleshooterActions(protocol: MeshProtocol): TroubleshooterActionHandlers {
  const global = useTroubleshooterActionsStore((s) => s.global);
  const specific = useTroubleshooterActionsStore((s) => s.byProtocol[protocol]);
  return useMemo(() => mergeTroubleshooterActions(global, specific), [global, specific]);
}
