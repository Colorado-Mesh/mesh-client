import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import RrcPanel from '@/renderer/components/RrcPanel';
import { hydrateRrcSatelliteSnapshot } from '@/renderer/lib/satellite/hydrateRrcSatelliteSnapshot';
import { readRrcSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';

import type { SatelliteHostProps } from '../SatellitePanelWindow';

/**
 * Full RRC panel in the pop-out. Snapshot hydrates hubs/rooms/members/transcript;
 * session actions command the main window (sidecar owner).
 */
export function SatelliteRrcHost({ snapshot, command, windowActions }: SatelliteHostProps) {
  const { t } = useTranslation();
  const data = readRrcSnapshot(snapshot);

  useEffect(() => {
    if (!data) return;
    hydrateRrcSatelliteSnapshot(data);
  }, [data]);

  const identityId = data?.identityId ?? null;
  const remoteSession = useMemo(() => {
    if (!data) return undefined;
    return {
      connectHub: (hash: string) => {
        command('rrcConnect', { hubDestHash: hash, identityId });
      },
      disconnectHub: () => {
        command('rrcDisconnect', { hubDestHash: data.hubDestHash, identityId });
      },
      joinRoom: (name: string, key?: string) => {
        command('rrcJoin', {
          hubDestHash: data.hubDestHash,
          room: name,
          key: key ?? null,
          identityId,
        });
      },
      partRoom: (name?: string) => {
        command('rrcLeave', {
          hubDestHash: data.hubDestHash,
          room: name ?? data.room,
          identityId,
        });
      },
      selectRoom: (name: string, opts?: { join?: boolean }) => {
        command('rrcSelectRoom', {
          hubDestHash: data.hubDestHash,
          room: name,
          join: opts?.join === true,
          identityId,
        });
      },
      refreshHubs: () => {
        command('rrcRefreshHubs', { identityId });
      },
      listRooms: () => {
        command('rrcListRooms', { hubDestHash: data.hubDestHash, identityId });
      },
      requestWho: (room: string) => {
        command('rrcWho', { hubDestHash: data.hubDestHash, room, identityId });
      },
      setNickname: (nickname: string) => {
        command('rrcSetNickname', {
          nickname,
          hubDestHash: data.hubDestHash,
          identityId,
        });
      },
    };
  }, [command, data, identityId]);

  if (!data) {
    return <p className="text-muted p-4 text-sm">{t('satellitePanel.waiting')}</p>;
  }

  return (
    <div className="h-full min-h-0">
      <RrcPanel
        isActive
        windowActions={windowActions}
        remoteSession={remoteSession}
        onOpenDm={(destinationHash) => {
          command('nomadOpenDm', { destinationHash, identityId });
        }}
      />
    </div>
  );
}
