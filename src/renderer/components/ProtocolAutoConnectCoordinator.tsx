import { useEffect } from 'react';

import { useProtocolRfAutoConnect } from '@/renderer/hooks/useProtocolRfAutoConnect';
import type { RfConnectAutomaticFn } from '@/renderer/lib/rfConnectionTypes';
import type { DeviceState } from '@/renderer/lib/types';

export type ProtocolRfAutoConnectId = 'meshtastic' | 'meshcore' | 'meshcom';

export interface ProtocolAutoConnectTarget {
  state: DeviceState;
  connectAutomatic: RfConnectAutomaticFn;
  /** False when the protocol is disabled in App → Protocols. */
  enabled?: boolean;
}

export interface ProtocolAutoConnectCoordinatorProps {
  meshtastic: ProtocolAutoConnectTarget;
  meshcore: ProtocolAutoConnectTarget;
  meshcom: ProtocolAutoConnectTarget;
  /** Reports whether a remembered startup RF auto-connect is still in flight. */
  onPendingChange?: (protocol: ProtocolRfAutoConnectId, pending: boolean) => void;
}

/**
 * Keeps remembered RF reconnects alive while ConnectionPanel is rendered only for the active tab.
 * App initializes dual-Noble ordering in a parent useLayoutEffect before this coordinator mounts.
 */
export function ProtocolAutoConnectCoordinator({
  meshtastic,
  meshcore,
  meshcom,
  onPendingChange,
}: ProtocolAutoConnectCoordinatorProps) {
  const meshtasticPending = useProtocolRfAutoConnect({
    protocol: 'meshtastic',
    state: meshtastic.state,
    connectAutomatic: meshtastic.connectAutomatic,
    enabled: meshtastic.enabled ?? true,
  });
  const meshcorePending = useProtocolRfAutoConnect({
    protocol: 'meshcore',
    state: meshcore.state,
    connectAutomatic: meshcore.connectAutomatic,
    enabled: meshcore.enabled ?? true,
  });
  const meshcomPending = useProtocolRfAutoConnect({
    protocol: 'meshcom',
    state: meshcom.state,
    connectAutomatic: meshcom.connectAutomatic,
    enabled: meshcom.enabled ?? true,
  });

  useEffect(() => {
    onPendingChange?.('meshtastic', meshtasticPending);
  }, [onPendingChange, meshtasticPending]);
  useEffect(() => {
    onPendingChange?.('meshcore', meshcorePending);
  }, [onPendingChange, meshcorePending]);
  useEffect(() => {
    onPendingChange?.('meshcom', meshcomPending);
  }, [onPendingChange, meshcomPending]);

  return null;
}
