import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meshProfileMtMcIdentityIds } from '@/shared/meshProfileIdentityIds';

import {
  fetchMeshcoreContactPathDiagnostics,
  MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_OTHER,
  type MeshcoreContactPathDiagnosticRow,
  selectMeshcoreContactPathDiagnostics,
} from './meshcoreContactPathDiagnostics';
import { setMeshProfileState } from './meshProfiles/meshProfileStore';

function row(
  partial: Partial<MeshcoreContactPathDiagnosticRow> &
    Pick<MeshcoreContactPathDiagnosticRow, 'nodeId'>,
): MeshcoreContactPathDiagnosticRow {
  return {
    advName: null,
    hopsAway: null,
    contactType: 1,
    onRadio: 0,
    lastAdvert: null,
    pubKeyPrefixHex: 'aabbccddeeff',
    bestPathHopCount: null,
    ...partial,
  };
}

describe('selectMeshcoreContactPathDiagnostics', () => {
  it('caps non-MeshCore exports and prefers on-radio contacts', () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      row({
        nodeId: i,
        onRadio: i < 3 ? 1 : 0,
        lastAdvert: i,
        bestPathBytes: i === 0 ? [1, 2] : [],
      }),
    );
    const selected = selectMeshcoreContactPathDiagnostics(rows, {
      activeProtocolIsMeshcore: false,
    });
    expect(selected).toHaveLength(MESHCORE_CONTACT_PATH_DIAGNOSTICS_CAP_OTHER);
    expect(selected.filter((r) => r.onRadio === 1)).toHaveLength(3);
    expect(selected.find((r) => r.nodeId === 0)?.bestPathBytes).toEqual([1, 2]);
    expect(selected.some((r) => r.bestPathBytes?.length === 0)).toBe(false);
  });
});

describe('fetchMeshcoreContactPathDiagnostics', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: undefined });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setMeshProfileState({ profiles: [], activeProfileId: null, loaded: false });
  });

  it('returns [] when electronAPI is unavailable', async () => {
    await expect(fetchMeshcoreContactPathDiagnostics()).resolves.toEqual([]);
  });

  it('returns redacted contact rows with best path from history', async () => {
    const pubKeyHex = 'ab'.repeat(32);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          getMeshcoreContacts: vi.fn().mockResolvedValue([
            {
              node_id: 0xab,
              public_key: pubKeyHex,
              adv_name: 'RPT',
              hops_away: 2,
              contact_type: 2,
              on_radio: 1,
              last_advert: 100,
            },
          ]),
          getAllMeshcorePathHistory: vi.fn().mockResolvedValue([
            {
              node_id: 0xab,
              path_bytes: JSON.stringify([0x11, 0x22]),
              hop_count: 2,
              success_count: 3,
              updated_at: 200,
            },
          ]),
        },
      },
    });

    const rows = await fetchMeshcoreContactPathDiagnostics();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      nodeId: 0xab,
      advName: 'RPT',
      hopsAway: 2,
      pubKeyPrefixHex: pubKeyHex.slice(0, 12),
      bestPathBytes: [0x11, 0x22],
      bestPathHopCount: 2,
    });
    expect(rows[0]?.pubKeyPrefixHex).toHaveLength(12);
  });

  it.each(['home', 'travel'])(
    'reads the contacts of the active profile (%s)',
    async (profileId) => {
      const saved: Record<string, string> = {
        [meshProfileMtMcIdentityIds('home').meshcore]: 'Home contact',
        [meshProfileMtMcIdentityIds('travel').meshcore]: 'Travel contact',
      };
      vi.stubGlobal('window', {
        electronAPI: {
          db: {
            getMeshcoreContacts: vi.fn((id: string) =>
              Promise.resolve([
                {
                  node_id: 1,
                  public_key: 'cd'.repeat(32),
                  adv_name: saved[id],
                  hops_away: 0,
                  contact_type: 1,
                  on_radio: 1,
                  last_advert: null,
                },
              ]),
            ),
            getAllMeshcorePathHistory: vi.fn().mockResolvedValue([]),
          },
        },
      });
      setMeshProfileState({ activeProfileId: profileId, loaded: true });

      const rows = await fetchMeshcoreContactPathDiagnostics();

      expect(rows.map((r) => r.advName)).toEqual([
        profileId === 'home' ? 'Home contact' : 'Travel contact',
      ]);
    },
  );

  it('skips malformed path_bytes and still returns contacts', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          getMeshcoreContacts: vi.fn().mockResolvedValue([
            {
              node_id: 1,
              public_key: 'cd'.repeat(32),
              adv_name: null,
              hops_away: 0,
              contact_type: 2,
              on_radio: 0,
              last_advert: null,
            },
          ]),
          getAllMeshcorePathHistory: vi.fn().mockResolvedValue([
            {
              node_id: 1,
              path_bytes: 'not-json',
              hop_count: 1,
              success_count: 0,
              updated_at: 1,
            },
          ]),
        },
      },
    });

    const rows = await fetchMeshcoreContactPathDiagnostics();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.bestPathBytes).toBeUndefined();
  });

  it('returns [] when IPC throws', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          getMeshcoreContacts: vi.fn().mockRejectedValue(new Error('db offline')),
          getAllMeshcorePathHistory: vi.fn(),
        },
      },
    });

    await expect(fetchMeshcoreContactPathDiagnostics()).resolves.toEqual([]);
  });
});
