import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockConsoleWarn } from '@/renderer/lib/vitestConsoleMock';
import type { RrcHubInfo } from '@/shared/rrc-types';

import { useRrcHubStore } from './rrcHubStore';

describe('rrcHubStore', () => {
  beforeEach(() => {
    useRrcHubStore.getState().clear();
    vi.stubGlobal('electronAPI', {
      reticulum: {
        rrc: {
          listHubs: vi.fn().mockResolvedValue({
            hubs: [
              {
                destination_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                display_name: 'Live Hub',
                source: 'discovered',
                hops: 2,
              },
            ],
          }),
          setFavorite: vi.fn().mockResolvedValue({ ok: true }),
          upsertHub: vi.fn().mockResolvedValue({
            ok: true,
            hub: {
              destination_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              display_name: 'Manual',
              source: 'manual',
            },
          }),
        },
        getStatus: vi.fn().mockResolvedValue({ running: true, port: 1, pid: 1 }),
      },
    });
  });

  it('starts with an empty hub map (no curated seed)', () => {
    expect(useRrcHubStore.getState().hubs.size).toBe(0);
  });

  it('merges discovered hubs from refresh', async () => {
    await useRrcHubStore.getState().refreshFromSidecar();
    const hub = useRrcHubStore.getState().getHub('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(hub?.display_name).toBe('Live Hub');
    expect(hub?.hops).toBe(2);
    expect(useRrcHubStore.getState().hubs.size).toBe(1);
  });

  it('upserts manual hubs', async () => {
    const hub = await useRrcHubStore
      .getState()
      .upsertManual('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'Manual');
    expect(hub?.destination_hash).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('lets announce set display name when no higher-priority name exists', () => {
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: 'dddddddddddddddddddddddddddddddd',
      display_name: 'LXMF Operator Name',
      source: 'discovered',
      name_source: 'announce',
    });
    expect(useRrcHubStore.getState().getHub('dddddddddddddddddddddddddddddddd')?.display_name).toBe(
      'LXMF Operator Name',
    );
  });

  it('keeps an outdated-announce flag across a WELCOME name update', () => {
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      display_name: 'Old Hub',
      source: 'discovered',
      name_source: 'announce',
      announce_stamped: false,
    });
    useRrcHubStore.getState().applyWelcomeName('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'Old Hub');
    expect(
      useRrcHubStore.getState().getHub('eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')?.announce_stamped,
    ).toBe(false);
  });

  it('rolls back only the favorite flag when setFavorite fails', async () => {
    const warn = mockConsoleWarn();
    const hash = 'ffffffffffffffffffffffffffffffff';
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: hash,
      display_name: 'Fav Hub',
      source: 'discovered',
      favorited: false,
      announce_stamped: false,
    });
    let resolveFavorite: ((value: { ok: boolean; error?: string }) => void) | undefined;
    vi.mocked(window.electronAPI.reticulum.rrc.setFavorite).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFavorite = resolve;
        }),
    );
    const pending = useRrcHubStore.getState().toggleFavorite(hash, true);
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: hash,
      display_name: 'Fav Hub',
      source: 'discovered',
      announce_stamped: true,
    });
    resolveFavorite?.({ ok: false, error: 'nope' });
    await pending;
    const hub = useRrcHubStore.getState().getHub(hash);
    expect(hub?.favorited).toBe(false);
    expect(hub?.announce_stamped).toBe(true);
    warn.restore();
  });

  it('keeps an announce stamp that arrived while refresh was pending', async () => {
    const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    let resolveList: ((value: { hubs: RrcHubInfo[] }) => void) | undefined;
    vi.mocked(window.electronAPI.reticulum.rrc.listHubs).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const pending = useRrcHubStore.getState().refreshFromSidecar();
    await vi.waitFor(() => {
      expect(resolveList).toBeTypeOf('function');
    });
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: hash,
      display_name: 'Live Hub',
      source: 'discovered',
      announce_stamped: true,
    });
    resolveList?.({
      hubs: [
        {
          destination_hash: hash,
          display_name: 'Live Hub',
          source: 'discovered',
          hops: 2,
          announce_stamped: false,
          favorited: false,
        },
      ],
    });
    await pending;
    expect(useRrcHubStore.getState().getHub(hash)?.announce_stamped).toBe(true);
  });

  it('keeps a newer unstamped announce that arrived while refresh was pending', async () => {
    const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: hash,
      display_name: 'Live Hub',
      source: 'discovered',
      announce_stamped: false,
    });
    let resolveList: ((value: { hubs: RrcHubInfo[] }) => void) | undefined;
    vi.mocked(window.electronAPI.reticulum.rrc.listHubs).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const pending = useRrcHubStore.getState().refreshFromSidecar();
    await vi.waitFor(() => {
      expect(resolveList).toBeTypeOf('function');
    });
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: hash,
      display_name: 'Live Hub',
      source: 'discovered',
      announce_stamped: false,
    });
    resolveList?.({
      hubs: [
        {
          destination_hash: hash,
          display_name: 'Live Hub',
          source: 'discovered',
          hops: 2,
          announce_stamped: true,
          favorited: false,
        },
      ],
    });
    await pending;
    expect(useRrcHubStore.getState().getHub(hash)?.announce_stamped).toBe(false);
  });

  it('keeps a satellite-hydrated announce stamp when a stale refresh finishes later', async () => {
    const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    let resolveList: ((value: { hubs: RrcHubInfo[] }) => void) | undefined;
    vi.mocked(window.electronAPI.reticulum.rrc.listHubs).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const pending = useRrcHubStore.getState().refreshFromSidecar();
    await vi.waitFor(() => {
      expect(resolveList).toBeTypeOf('function');
    });
    useRrcHubStore.getState().hydrateSatelliteHubs(
      new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Live Hub',
            source: 'discovered',
            announce_stamped: false,
          },
        ],
      ]),
    );
    resolveList?.({
      hubs: [
        {
          destination_hash: hash,
          display_name: 'Live Hub',
          source: 'discovered',
          hops: 2,
          announce_stamped: true,
          favorited: false,
        },
      ],
    });
    await pending;
    expect(useRrcHubStore.getState().getHub(hash)?.announce_stamped).toBe(false);
  });

  it('applies WELCOME hub name over announce', () => {
    useRrcHubStore.getState().upsertFromEvent({
      destination_hash: 'cccccccccccccccccccccccccccccccc',
      display_name: 'LXMF Name',
      source: 'discovered',
      name_source: 'announce',
    });
    useRrcHubStore.getState().applyWelcomeName('cccccccccccccccccccccccccccccccc', 'RNS Community');
    expect(useRrcHubStore.getState().getHub('cccccccccccccccccccccccccccccccc')?.display_name).toBe(
      'RNS Community',
    );
  });
});
