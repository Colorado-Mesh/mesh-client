import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetSarnegStoreForTests,
  SARNEG_BUNDLE_SECRET_KEY,
  useSarnegStore,
} from './sarnegStore';

const setSecureSecret = vi.fn<
  (key: string, value: string, requirePersistent?: boolean) => Promise<{ persistent: boolean }>
>(() => Promise.resolve({ persistent: true }));
const removeSecureSecret = vi.fn<(key: string) => Promise<void>>(() => Promise.resolve());
const getCachedSecureSecret = vi.fn<(key: string) => string | null>(() => null);

vi.mock('@/renderer/lib/secureSecretStorage', () => ({
  setSecureSecret: (...args: [string, string]) => setSecureSecret(...args),
  removeSecureSecret: (...args: [string]) => removeSecureSecret(...args),
  getCachedSecureSecret: (...args: [string]) => getCachedSecureSecret(...args),
}));

describe('sarnegStore', () => {
  beforeEach(() => {
    setSecureSecret.mockClear();
    removeSecureSecret.mockClear();
    getCachedSecureSecret.mockReset();
    getCachedSecureSecret.mockReturnValue(null);
    __resetSarnegStoreForTests();
  });

  it('sets primary word and persists bundle', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    expect(setSecureSecret).toHaveBeenCalledWith(
      SARNEG_BUNDLE_SECRET_KEY,
      expect.stringContaining('"primary":"BLACKHORSE"'),
    );
  });

  it('exports and imports share blobs', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    await useSarnegStore.getState().addDatedWord('2099-01-01', 'ABCDEFGHJK');
    const share = useSarnegStore.getState().exportShare();
    expect(share).toContain('SARNEG1:BLACKHORSE');
    __resetSarnegStoreForTests();
    const result = await useSarnegStore.getState().importShare(share!);
    expect(result).toEqual({ ok: true, persistent: true });
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    expect(useSarnegStore.getState().datedWords).toEqual([
      { date: '2099-01-01', word: 'ABCDEFGHJK' },
    ]);
  });

  it('forgetAll clears state and removes secret', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    await useSarnegStore.getState().forgetAll();
    expect(useSarnegStore.getState().primaryWord).toBeNull();
    expect(removeSecureSecret).toHaveBeenCalledWith(SARNEG_BUNDLE_SECRET_KEY);
  });

  it('propagates forgetAll remove failures after clearing memory', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    removeSecureSecret.mockRejectedValueOnce(new Error('keyring down'));
    await expect(useSarnegStore.getState().forgetAll()).rejects.toThrow('keyring down');
    expect(useSarnegStore.getState().primaryWord).toBeNull();
  });

  it('does not publish primary word when persist fails', async () => {
    setSecureSecret.mockRejectedValueOnce(new Error('persist failed'));
    await expect(useSarnegStore.getState().setPrimaryWord('BLACKHORSE')).rejects.toThrow(
      'persist failed',
    );
    expect(useSarnegStore.getState().primaryWord).toBeNull();
  });

  it('forgetAll invalidates a pending save but allows a save requested after', async () => {
    let releasePersist!: () => void;
    const gate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    setSecureSecret.mockImplementationOnce(async () => {
      await gate;
      return { persistent: true };
    });
    const pending = useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    await useSarnegStore.getState().forgetAll();
    releasePersist();
    await pending;
    expect(useSarnegStore.getState().primaryWord).toBeNull();

    setSecureSecret.mockResolvedValue({ persistent: true });
    await useSarnegStore.getState().setPrimaryWord('ABCDEFGHJK');
    expect(useSarnegStore.getState().primaryWord).toBe('ABCDEFGHJK');
  });

  it('hydrates from cached secret and burns when past burnDate', async () => {
    getCachedSecureSecret.mockReturnValue(
      JSON.stringify({
        primary: 'BLACKHORSE',
        dated: [],
        burnDate: '2000-01-01',
        keepGridZoneInClear: false,
        sendWithoutTag: false,
        decodeUnmarked: false,
        sardot: null,
        dayNumber: null,
        dayLetter: null,
      }),
    );
    await useSarnegStore.getState().hydrate();
    expect(useSarnegStore.getState().primaryWord).toBeNull();
    expect(removeSecureSecret).toHaveBeenCalled();
  });

  it('rejects a burn date before UTC today without wiping the word', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    await expect(useSarnegStore.getState().setOptions({ burnDate: '2000-01-01' })).rejects.toThrow(
      /before today/,
    );
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    expect(useSarnegStore.getState().burnDate).toBeNull();
  });

  it('rejects a dated word before UTC today', async () => {
    await expect(
      useSarnegStore.getState().addDatedWord('2000-01-01', 'ABCDEFGHJK'),
    ).rejects.toThrow(/before today/);
    expect(useSarnegStore.getState().datedWords).toEqual([]);
  });

  it('asks before replacing a different primary word', async () => {
    await useSarnegStore.getState().setPrimaryWord('BLACKHORSE');
    expect(await useSarnegStore.getState().importShare('SARNEG1:AFTERSHOCK')).toEqual({
      ok: false,
      needsConfirm: true,
    });
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    expect(
      await useSarnegStore.getState().importShare('SARNEG1:AFTERSHOCK', { replaceConfirmed: true }),
    ).toEqual({ ok: true, persistent: true });
    expect(useSarnegStore.getState().primaryWord).toBe('AFTERSHOCK');
  });

  it('keeps the saved letter when a new letter is invalid', async () => {
    await useSarnegStore.getState().setDayChallenge(7, 'Q');
    await expect(useSarnegStore.getState().setDayChallenge(7, '12')).rejects.toThrow(/bad letter/);
    expect(useSarnegStore.getState().dayLetter).toBe('Q');
  });

  it('writes back dated words pruned during hydrate', async () => {
    getCachedSecureSecret.mockReturnValue(
      JSON.stringify({
        primary: 'BLACKHORSE',
        dated: [{ date: '2000-01-01', word: 'ABCDEFGHJK' }],
        burnDate: null,
        keepGridZoneInClear: false,
        sendWithoutTag: false,
        decodeUnmarked: false,
        sardot: null,
        dayNumber: null,
        dayLetter: null,
      }),
    );
    await useSarnegStore.getState().hydrate();
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    expect(useSarnegStore.getState().datedWords).toEqual([]);
    expect(setSecureSecret).toHaveBeenCalledWith(
      SARNEG_BUNDLE_SECRET_KEY,
      expect.not.stringContaining('2000-01-01'),
    );
  });

  it('burns at the next UTC midnight without a restart', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T23:59:30.000Z'));
    getCachedSecureSecret.mockReturnValue(
      JSON.stringify({
        primary: 'BLACKHORSE',
        dated: [],
        burnDate: '2026-06-01',
        keepGridZoneInClear: false,
        sendWithoutTag: false,
        decodeUnmarked: false,
        sardot: null,
        dayNumber: null,
        dayLetter: null,
      }),
    );
    await useSarnegStore.getState().hydrate();
    expect(useSarnegStore.getState().primaryWord).toBe('BLACKHORSE');
    vi.setSystemTime(new Date('2026-06-02T00:00:05.000Z'));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(useSarnegStore.getState().primaryWord).toBeNull();
    vi.useRealTimers();
  });

  it('wordForTimestamp uses dated word', () => {
    __resetSarnegStoreForTests({
      primary: 'BLACKHORSE',
      dated: [{ date: '2026-12-01', word: 'QZWMXTRKVJ' }],
    });
    const at = Date.UTC(2026, 11, 1, 12);
    expect(useSarnegStore.getState().wordForTimestamp(at)).toBe('QZWMXTRKVJ');
  });

  it('CHAT-15: hydrate never publishes expired secrets to subscribers before burning', async () => {
    const observedWords: (string | null)[] = [];
    const unsub = useSarnegStore.subscribe((s) => {
      observedWords.push(s.primaryWord);
    });
    try {
      getCachedSecureSecret.mockReturnValue(
        JSON.stringify({
          primary: 'BLACKHORSE',
          dated: [],
          burnDate: '2000-01-01',
          keepGridZoneInClear: false,
          sendWithoutTag: false,
          decodeUnmarked: false,
          sardot: null,
          dayNumber: null,
          dayLetter: null,
        }),
      );
      await useSarnegStore.getState().hydrate();
      expect(observedWords).not.toContain('BLACKHORSE');
      expect(useSarnegStore.getState().primaryWord).toBeNull();
      expect(removeSecureSecret).toHaveBeenCalledWith(SARNEG_BUNDLE_SECRET_KEY);
    } finally {
      unsub();
    }
  });

  it('CHAT-15: enforces burnDate across sleep/wake in wordForNow, exportShare, setOptions, importShare, and powerResume/visibility', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
      const resumeHolder: { cb: (() => void) | null } = { cb: null };
      const prevElectron = window.electronAPI;
      window.electronAPI = {
        ...prevElectron,
        onPowerResume: vi.fn((cb: () => void) => {
          resumeHolder.cb = cb;
          return () => {
            resumeHolder.cb = null;
          };
        }),
      };

      try {
        getCachedSecureSecret.mockReturnValue(
          JSON.stringify({
            primary: 'BLACKHORSE',
            dated: [],
            burnDate: '2026-06-01',
            keepGridZoneInClear: false,
            sendWithoutTag: false,
            decodeUnmarked: false,
            sardot: null,
            dayNumber: null,
            dayLetter: null,
          }),
        );
        await useSarnegStore.getState().hydrate();
        expect(useSarnegStore.getState().wordForNow()).toBe('BLACKHORSE');
        expect(useSarnegStore.getState().exportShare()).toBe('SARNEG1:BLACKHORSE');

        // Simulate laptop sleep across UTC midnight past burnDate WITHOUT firing setTimeout.
        vi.setSystemTime(new Date('2026-06-03T08:00:00.000Z'));

        // wordForNow & exportShare immediately return null and schedule forgetAll.
        expect(useSarnegStore.getState().wordForNow()).toBeNull();
        expect(useSarnegStore.getState().exportShare()).toBeNull();
        await vi.advanceTimersByTimeAsync(0);
        expect(useSarnegStore.getState().primaryWord).toBeNull();
        expect(removeSecureSecret).toHaveBeenCalled();

        // Re-seed expired state and verify onPowerResume triggers burn.
        removeSecureSecret.mockClear();
        useSarnegStore.setState({
          primaryWord: 'BLACKHORSE',
          burnDate: '2026-06-01',
          hydrated: true,
        });
        expect(resumeHolder.cb).not.toBeNull();
        resumeHolder.cb?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(useSarnegStore.getState().primaryWord).toBeNull();
        expect(removeSecureSecret).toHaveBeenCalled();

        // Re-seed expired state and verify setOptions burns instead of throwing.
        removeSecureSecret.mockClear();
        useSarnegStore.setState({
          primaryWord: 'BLACKHORSE',
          burnDate: '2026-06-01',
          hydrated: true,
        });
        await expect(
          useSarnegStore.getState().setOptions({ sendWithoutTag: true }),
        ).resolves.toBeUndefined();
        expect(useSarnegStore.getState().primaryWord).toBeNull();

        // Re-seed expired state and verify importShare replaces cleanly and clears expired burnDate.
        useSarnegStore.setState({
          primaryWord: 'BLACKHORSE',
          burnDate: '2026-06-01',
          hydrated: true,
        });
        const imported = await useSarnegStore.getState().importShare('SARNEG1:AFTERSHOCK');
        expect(imported).toEqual({ ok: true, persistent: true });
        expect(useSarnegStore.getState().primaryWord).toBe('AFTERSHOCK');
        expect(useSarnegStore.getState().burnDate).toBeNull();
        // Subsequent UTC refresh must NOT wipe the newly imported bundle.
        await useSarnegStore.getState().refreshSarnegUtcDay();
        expect(useSarnegStore.getState().primaryWord).toBe('AFTERSHOCK');
      } finally {
        window.electronAPI = prevElectron;
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('invalidates pre-burn queued edits when setOptions burns across expiration', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-01T23:59:59.000Z'));
      useSarnegStore.setState({
        primaryWord: 'BLACKHORSE',
        burnDate: '2026-06-01',
        hydrated: true,
      });

      let releaseFirstWrite!: () => void;
      const firstWriteGate = new Promise<void>((resolve) => {
        releaseFirstWrite = resolve;
      });
      setSecureSecret.mockImplementationOnce(async () => {
        await firstWriteGate;
        return { persistent: true };
      });
      const inFlight = useSarnegStore.getState().setDayChallenge(3, 'A');
      const queuedOptions = useSarnegStore.getState().setOptions({ sendWithoutTag: true });
      const queuedWord = useSarnegStore.getState().setPrimaryWord('AFTERSHOCK');

      // Advance past UTC midnight while first mutation is in flight.
      vi.setSystemTime(new Date('2026-06-02T00:00:01.000Z'));
      releaseFirstWrite();
      await Promise.all([inFlight, queuedOptions, queuedWord]);

      // The burn inside queuedOptions advanced bundleEpoch, invalidating queuedWord.
      expect(useSarnegStore.getState().primaryWord).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels importShare when forgetAll runs during the expired-bundle burn wait', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-06-02T08:00:00.000Z'));
      useSarnegStore.setState({
        primaryWord: 'BLACKHORSE',
        burnDate: '2026-06-01',
        hydrated: true,
      });

      let releaseRemove!: () => void;
      const removeGate = new Promise<void>((resolve) => {
        releaseRemove = resolve;
      });
      let notifyRemoveStarted!: () => void;
      const removeStarted = new Promise<void>((resolve) => {
        notifyRemoveStarted = resolve;
      });
      removeSecureSecret.mockImplementationOnce(async () => {
        notifyRemoveStarted();
        await removeGate;
      });

      const importPromise = useSarnegStore.getState().importShare('SARNEG1:AFTERSHOCK');
      // Wait until importShare is actively awaiting removeSecureSecret.
      await removeStarted;
      const forgetPromise = useSarnegStore.getState().forgetAll();
      releaseRemove();
      const [importResult] = await Promise.all([importPromise, forgetPromise]);

      expect(importResult).toEqual({ ok: false });
      expect(useSarnegStore.getState().primaryWord).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
