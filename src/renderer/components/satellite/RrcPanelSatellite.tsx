import { useMemo } from 'react';

import RrcPanel, { type RrcPanelProps } from '@/renderer/components/RrcPanel';
import { useConversationMutes } from '@/renderer/hooks/useConversationMutes';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { filterBlockedRrcMessages } from '@/renderer/lib/rrcBlocklist';
import { isRrcRoomMuted } from '@/renderer/lib/rrcMention';
import { buildRrcSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import { selectRrcActiveRoomMessages, useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';

import { SatellitePanelSlot } from './SatellitePanelSlot';

/** Publishes the active RRC room while the panel is open in another window. */
export default function RrcPanelSatellite(props: RrcPanelProps) {
  const status = useRrcSessionStore((s) => s.status);
  const hubDestHash = useRrcSessionStore((s) => s.hubDestHash);
  const hubName = useRrcSessionStore((s) => s.hubName);
  const activeRoom = useRrcSessionStore((s) => s.activeRoom);
  const nickname = useRrcSessionStore((s) => s.nickname);
  const localIdentityHash = useRrcSessionStore((s) => s.localIdentityHash);
  const capabilities = useRrcSessionStore((s) => s.capabilities);
  const limits = useRrcSessionStore((s) => s.limits);
  const rooms = useRrcSessionStore((s) => s.rooms);
  const listedRooms = useRrcSessionStore((s) => s.listedRooms);
  const unreadByRoom = useRrcSessionStore((s) => s.unreadByRoom);
  const unreadByHub = useRrcSessionStore((s) => s.unreadByHub);
  const sessionsByHub = useRrcSessionStore((s) => s.sessionsByHub);
  const hubs = useRrcHubStore((s) => s.hubs);
  const storedMessages = useRrcSessionStore(selectRrcActiveRoomMessages);
  const blocked = useBlockStore((s) => s.byProtocol.reticulum?.hashes);
  const [mutedViews] = useConversationMutes('reticulum');
  const messages = useMemo(
    () => filterBlockedRrcMessages(storedMessages, localIdentityHash, blocked),
    [blocked, localIdentityHash, storedMessages],
  );
  const muted =
    hubDestHash && activeRoom ? isRrcRoomMuted(hubDestHash, activeRoom, mutedViews) : false;
  const snapshot = useMemo(() => {
    const unreadRoom: Record<string, number> = {};
    for (const [room, count] of unreadByRoom) unreadRoom[room] = count;
    const unreadHub: Record<string, number> = {};
    for (const [hub, count] of unreadByHub) unreadHub[hub] = count;
    return buildRrcSnapshot({
      identityId: getIdentityIdForProtocol('reticulum'),
      hubDestHash,
      hubName,
      room: activeRoom,
      status,
      nickname,
      muted,
      localIdentityHash,
      sidecarRunning: true,
      capabilities,
      limits,
      hubs: [...hubs.values()].map((hub) => ({
        destination_hash: hub.destination_hash,
        display_name: hub.display_name ?? null,
        favorited: hub.favorited === true,
        source: hub.source ?? null,
        hops: hub.hops ?? null,
        announce_stamped: hub.announce_stamped ?? null,
      })),
      rooms: [...rooms.values()].map((room) => ({
        name: room.name,
        topic: room.topic ?? null,
        member_count: room.member_count ?? room.members?.length ?? 0,
        members: (room.members ?? []).map((member) => ({
          identity_hash: member.identity_hash,
          nickname: member.nickname ?? null,
        })),
      })),
      listedRooms: listedRooms.map((room) => ({
        name: room.name,
        topic: room.topic ?? null,
      })),
      sessions: [...sessionsByHub.entries()].map(([hub, session]) => ({
        hub,
        status: session.status,
        hubName: session.hubName,
        activeRoom: session.activeRoom,
      })),
      unreadByRoom: unreadRoom,
      unreadByHub: unreadHub,
      messages,
    });
  }, [
    activeRoom,
    capabilities,
    hubDestHash,
    hubName,
    hubs,
    limits,
    listedRooms,
    localIdentityHash,
    messages,
    muted,
    nickname,
    rooms,
    sessionsByHub,
    status,
    unreadByHub,
    unreadByRoom,
  ]);
  return (
    <SatellitePanelSlot slot="rrc" snapshot={snapshot} active={props.isActive}>
      {(windowActions) => <RrcPanel {...props} windowActions={windowActions} />}
    </SatellitePanelSlot>
  );
}
