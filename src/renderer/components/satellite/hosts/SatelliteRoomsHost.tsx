import { useLayoutEffect, useState } from 'react';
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
export function SatelliteRoomsHost({ snapshot, command, windowActions }: SatelliteHostProps) {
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
  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }
  const identityId = data.identityId;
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
        onLoginRoom={(nodeId, password, opts) => {
          command('loginRoom', {
            nodeId,
            password,
            rememberPassword: opts?.rememberPassword === true,
            forceRelogin: opts?.forceRelogin === true,
            guestPassword: opts?.guestPassword,
            adminPassword: opts?.adminPassword,
            identityId,
          });
          return Promise.resolve();
        }}
        onCancelRoomLogin={(nodeId) => {
          command('cancelRoomLogin', { nodeId, identityId });
        }}
        onLeaveRoom={(nodeId) => {
          command('leaveRoom', { nodeId, identityId });
          return Promise.resolve();
        }}
        onSendRoomPost={(nodeId, text) => {
          command('postRoom', { nodeId, text, identityId });
          return Promise.resolve();
        }}
        onSendRoomAdminCli={() => Promise.resolve('')}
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
