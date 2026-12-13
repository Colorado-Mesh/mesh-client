import { rrcSendBounded } from '@/renderer/lib/rrc/rrcSendBounded';
import { isRrcDmRoom } from '@/renderer/lib/rrcDmRoom';
import { computeRrcByteLimitStatus } from '@/renderer/lib/rrcHubLimits';
import { RRC_NICKNAME_STORAGE_KEY, useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';
import type { RrcRoomInfo, RrcRoomMember, RrcSessionStatus } from '@/shared/rrc-types';

export type RrcApplyNicknameResult =
  | { ok: true }
  | { ok: false; kind: 'overMax'; limit: number }
  | { ok: false; kind: 'hub'; message: string };

function resolveHubSnapshot(hubDestHash: string | null): {
  hub: string | null;
  status: RrcSessionStatus;
  activeRoom: string | null;
  membersForRoom: RrcRoomMember[];
} {
  const session = useRrcSessionStore.getState();
  if (!hubDestHash) {
    return {
      hub: null,
      status: session.status,
      activeRoom: session.activeRoom,
      membersForRoom: [],
    };
  }
  const hub = hubDestHash.trim().toLowerCase();
  const focused = session.hubDestHash?.trim().toLowerCase() === hub;
  const hubSession = session.sessionsByHub.get(hub);
  const status = focused ? session.status : (hubSession?.status ?? 'disconnected');
  const activeRoom = focused ? session.activeRoom : (hubSession?.activeRoom ?? null);
  const rooms: Map<string, RrcRoomInfo> = focused
    ? session.rooms
    : (hubSession?.rooms ?? new Map<string, RrcRoomInfo>());
  const membersForRoom =
    activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)
      ? (rooms.get(activeRoom)?.members ?? [])
      : [];
  return { hub, status, activeRoom, membersForRoom };
}

/** Apply `/nick` on the main window (owns the sidecar and publishes RRC snapshots). */
export async function rrcApplyNicknameChange(
  nickname: string,
  opts?: { hubDestHash?: string | null },
): Promise<RrcApplyNicknameResult> {
  const session = useRrcSessionStore.getState();
  const hubKey =
    opts?.hubDestHash?.trim().toLowerCase() || session.hubDestHash?.trim().toLowerCase() || null;
  const nickLim = computeRrcByteLimitStatus(nickname, session.limits.max_nick_bytes);
  if (nickLim?.phase === 'overMax') {
    return { ok: false, kind: 'overMax', limit: nickLim.limit };
  }

  const { hub, status, activeRoom, membersForRoom } = resolveHubSnapshot(hubKey);
  const isActiveOnHub = status === 'active' && hub != null;

  if (isActiveOnHub) {
    const nickRes = await window.electronAPI.reticulum.rrc.setNickname({
      nickname,
      hub_dest_hash: hub,
    });
    if (!nickRes.ok) {
      return { ok: false, kind: 'hub', message: nickRes.error ?? 'rrc.sendFailed' };
    }
  }

  session.setNickname(nickname);
  try {
    localStorage.setItem(RRC_NICKNAME_STORAGE_KEY, nickname);
  } catch (e: unknown) {
    console.debug('[rrcApplyNickname] catch:', e);
  }

  if (isActiveOnHub && hub) {
    const hubRoom =
      activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)
        ? activeRoom
        : undefined;
    void rrcSendBounded({
      hub_dest_hash: hub,
      room: hubRoom,
      body: '/who',
      type: 'msg',
    }).catch((e: unknown) => {
      console.debug('[rrcApplyNickname] /who catch:', e);
    });
  }

  const selfHash = session.localIdentityHash;
  if (selfHash && activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)) {
    const next = membersForRoom.map((m) =>
      m.identity_hash.toLowerCase() === selfHash ? { ...m, nickname } : m,
    );
    if (!next.some((m) => m.identity_hash.toLowerCase() === selfHash)) {
      next.push({ identity_hash: selfHash, nickname });
    }
    useRrcSessionStore.getState().mergeRoomMembers(activeRoom, next, 'replace', hub ?? undefined);
  }

  return { ok: true };
}
