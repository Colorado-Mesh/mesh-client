import { rrcSendBounded } from '@/renderer/lib/rrc/rrcSendBounded';
import { isRrcDmRoom } from '@/renderer/lib/rrcDmRoom';
import { computeRrcByteLimitStatus } from '@/renderer/lib/rrcHubLimits';
import { RRC_NICKNAME_STORAGE_KEY, useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';

export type RrcApplyNicknameResult =
  | { ok: true }
  | { ok: false; kind: 'overMax'; limit: number }
  | { ok: false; kind: 'hub'; message: string };

/** Apply `/nick` on the main window (owns the sidecar and publishes RRC snapshots). */
export async function rrcApplyNicknameChange(nickname: string): Promise<RrcApplyNicknameResult> {
  const session = useRrcSessionStore.getState();
  const nickLim = computeRrcByteLimitStatus(nickname, session.limits.max_nick_bytes);
  if (nickLim?.phase === 'overMax') {
    return { ok: false, kind: 'overMax', limit: nickLim.limit };
  }

  session.setNickname(nickname);
  try {
    localStorage.setItem(RRC_NICKNAME_STORAGE_KEY, nickname);
  } catch (e: unknown) {
    console.debug('[rrcApplyNickname] catch:', e);
  }

  const { hubDestHash, status, activeRoom, rooms } = session;
  if (status === 'active' && hubDestHash) {
    const nickRes = await window.electronAPI.reticulum.rrc.setNickname({
      nickname,
      hub_dest_hash: hubDestHash,
    });
    if (!nickRes.ok) {
      return { ok: false, kind: 'hub', message: nickRes.error ?? 'rrc.sendFailed' };
    }
    const hubRoom =
      activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)
        ? activeRoom
        : undefined;
    void rrcSendBounded({
      hub_dest_hash: hubDestHash,
      room: hubRoom,
      body: '/who',
      type: 'msg',
    }).catch((e: unknown) => {
      console.debug('[rrcApplyNickname] /who catch:', e);
    });
  }

  const selfHash = session.localIdentityHash;
  if (selfHash && activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)) {
    const members = rooms.get(activeRoom)?.members ?? [];
    const next = members.map((m) =>
      m.identity_hash.toLowerCase() === selfHash ? { ...m, nickname } : m,
    );
    if (!next.some((m) => m.identity_hash.toLowerCase() === selfHash)) {
      next.push({ identity_hash: selfHash, nickname });
    }
    useRrcSessionStore.getState().mergeRoomMembers(activeRoom, next, 'replace');
  }

  return { ok: true };
}
