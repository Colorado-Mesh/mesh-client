// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { rrcApplyNicknameChange } from '@/renderer/lib/rrc/rrcApplyNickname';
import { useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';
import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

const HUB_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HUB_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('rrcApplyNicknameChange', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.electronAPI = createElectronAPIMock();
    useRrcSessionStore.getState().clearSession();
    vi.spyOn(window.electronAPI.reticulum.rrc, 'setNickname').mockResolvedValue({ ok: true });
    vi.spyOn(window.electronAPI.reticulum.rrc, 'send').mockResolvedValue({ ok: true });
  });

  it('updates the captured hub roster after hub focus moves elsewhere', async () => {
    useRrcSessionStore.setState({
      hubDestHash: HUB_B,
      status: 'active',
      activeRoom: 'lobby',
      localIdentityHash: '11223344556677889900aabbccddeeff',
      rooms: new Map([
        [
          'lobby',
          {
            name: 'lobby',
            topic: null,
            member_count: 1,
            members: [{ identity_hash: '11223344556677889900aabbccddeeff', nickname: 'old' }],
          },
        ],
      ]),
      sessionsByHub: new Map([
        [
          HUB_A,
          {
            generation: 1,
            status: 'active',
            hubName: 'A',
            capabilities: {},
            limits: {},
            rooms: new Map([
              [
                'general',
                {
                  name: 'general',
                  topic: null,
                  member_count: 1,
                  members: [{ identity_hash: '11223344556677889900aabbccddeeff', nickname: 'old' }],
                },
              ],
            ]),
            listedRooms: [],
            listedRoomsDirectoryOpen: false,
            activeRoom: 'general',
            lastError: null,
            moderationBanner: null,
            unreadByRoom: new Map(),
            unreadStartedAtByRoom: new Map(),
            partIntentRooms: new Set(),
            disconnectIntent: false,
            whoRequestedRooms: new Set(),
            whoTranscriptShownRooms: new Set(),
            whoTranscriptForceRooms: new Set(),
            whoReplyPendingRooms: new Set(),
          },
        ],
      ]),
    });

    const result = await rrcApplyNicknameChange('new-nick', { hubDestHash: HUB_A });
    expect(result).toEqual({ ok: true });
    const hubA = useRrcSessionStore.getState().sessionsByHub.get(HUB_A);
    expect(hubA?.rooms.get('general')?.members?.[0]?.nickname).toBe('new-nick');
    expect(useRrcSessionStore.getState().rooms.get('lobby')?.members?.[0]?.nickname).toBe('old');
  });
});
