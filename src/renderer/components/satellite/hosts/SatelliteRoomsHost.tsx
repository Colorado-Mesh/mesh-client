import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import RoomsPanel from '@/renderer/components/RoomsPanel';
import {
  meshcoreNotifyRoomSessionChanged,
  meshcoreSyncRoomSessionMirror,
} from '@/renderer/lib/meshcoreRoomSession';
import {
  readRoomsSnapshot,
  satelliteNodesToMap,
} from '@/renderer/lib/satellite/satelliteSnapshots';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

/** Full Rooms panel. Login, leave, and posts are commands; windowActions sit in the panel chrome. */
export function SatelliteRoomsHost({
  snapshot,
  command,
  commandWithAck,
  windowActions,
}: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readRoomsSnapshot(snapshot);
  const sessionKey = data
    ? data.sessions
        .map((session) => `${session.nodeId}:${session.role}`)
        .sort()
        .join('|')
    : null;
  const [appliedSessionKey, setAppliedSessionKey] = useState<string | null>(null);
  if (data && sessionKey !== appliedSessionKey) {
    meshcoreSyncRoomSessionMirror(data.sessions);
    setAppliedSessionKey(sessionKey);
  }
  useLayoutEffect(() => {
    if (appliedSessionKey === null) return;
    meshcoreNotifyRoomSessionChanged();
  }, [appliedSessionKey]);
  const selectionRef = useRef<{ roomId: number | null; identityId: string | null }>({
    roomId: null,
    identityId: null,
  });
  const lastDispatchedSelectionRef = useRef<number | null | undefined>(undefined);
  useLayoutEffect(() => {
    selectionRef.current = {
      roomId: data?.selectedRoomId ?? null,
      identityId: data?.identityId ?? null,
    };
    lastDispatchedSelectionRef.current = undefined;
  }, [data?.selectedRoomId, data?.identityId]);
  const onSelectedRoomIdChange = useCallback(
    (roomId: number | null) => {
      const latest = selectionRef.current;
      if (roomId === lastDispatchedSelectionRef.current) return;
      if (roomId === latest.roomId && lastDispatchedSelectionRef.current === undefined) return;
      lastDispatchedSelectionRef.current = roomId;
      command('selectRoom', { roomId, identityId: latest.identityId });
    },
    [command],
  );
  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }
  const identityId = data.identityId;
  const runCommand = async (type: string, payload: unknown): Promise<void> => {
    const res = await commandWithAck(type, payload);
    if (!res.ok) throw new Error(res.error ?? 'unavailable');
  };
  return (
    <div className="h-full min-h-0">
      <RoomsPanel
        nodes={satelliteNodesToMap(data.nodes)}
        messages={data.messages}
        myNodeNum={data.myNodeNum}
        isConnected={data.isConnected}
        connectionType={data.connectionType}
        isActive
        identityId={identityId}
        initialRoomTarget={data.selectedRoomId ?? undefined}
        windowActions={windowActions}
        onLoginRoom={(nodeId, password, opts) =>
          runCommand('loginRoom', {
            nodeId,
            password,
            rememberPassword: opts?.rememberPassword === true,
            forceRelogin: opts?.forceRelogin === true,
            guestPassword: opts?.guestPassword,
            adminPassword: opts?.adminPassword,
            identityId,
          })
        }
        onCancelRoomLogin={(nodeId) => {
          command('cancelRoomLogin', { nodeId, identityId });
        }}
        onLeaveRoom={(nodeId) => runCommand('leaveRoom', { nodeId, identityId })}
        onSendRoomPost={(nodeId, text) => runCommand('postRoom', { nodeId, text, identityId })}
        onSelectedRoomIdChange={onSelectedRoomIdChange}
        onOpenGlobalMessageSearch={() => {
          command('openGlobalSearch', { identityId });
        }}
        onOpenRepeaterOps={(nodeId) => {
          command('openRepeaterOps', { nodeId, identityId });
        }}
        onOpenRoomServers={() => {
          command('openRoomServers', { identityId });
        }}
        onMessageNode={(nodeNum) => {
          command('openMeshcoreDm', { nodeId: nodeNum, identityId });
        }}
      />
    </div>
  );
}
