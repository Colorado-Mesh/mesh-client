import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  prunePastDatedWords,
  resolveWordForTimestamp,
  utcDateString,
} from '@/renderer/lib/sarneg/codec';
import {
  isValidUtcCalendarDate,
  parseSarnegShare,
  serializeSarnegShare,
} from '@/renderer/lib/sarneg/shareFormat';
import {
  isValidSarnegLatLon,
  type SarnegDatedWord,
  type SarnegLatLon,
} from '@/renderer/lib/sarneg/types';
import { validateSarnegWord } from '@/renderer/lib/sarneg/word';
import {
  getCachedSecureSecret,
  removeSecureSecret,
  setSecureSecret,
} from '@/renderer/lib/secureSecretStorage';

export const SARNEG_BUNDLE_SECRET_KEY = 'sarneg:bundle';
const WORD_REVEAL_MS = 30_000;

export interface SarnegBundle {
  primary: string | null;
  dated: SarnegDatedWord[];
  burnDate: string | null;
  keepGridZoneInClear: boolean;
  sendWithoutTag: boolean;
  decodeUnmarked: boolean;
  sardot: SarnegLatLon | null;
  dayNumber: number | null;
  dayLetter: string | null;
}

const EMPTY_BUNDLE: SarnegBundle = {
  primary: null,
  dated: [],
  burnDate: null,
  keepGridZoneInClear: false,
  sendWithoutTag: false,
  decodeUnmarked: false,
  sardot: null,
  dayNumber: null,
  dayLetter: null,
};

function parseBundle(raw: string | null): SarnegBundle {
  if (raw == null || raw === '') return { ...EMPTY_BUNDLE };
  try {
    const v: unknown = JSON.parse(raw);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ...EMPTY_BUNDLE };
    const o = v as Record<string, unknown>;
    const primaryValidated =
      typeof o.primary === 'string' ? validateSarnegWord(o.primary) : { ok: false as const };
    const primary = primaryValidated.ok ? primaryValidated.word : null;
    const datedRaw = Array.isArray(o.dated) ? o.dated : [];
    const dated: SarnegDatedWord[] = [];
    for (const row of datedRaw) {
      if (row === null || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      if (typeof r.date !== 'string' || typeof r.word !== 'string') continue;
      const w = validateSarnegWord(r.word);
      if (!w.ok) continue;
      if (!isValidUtcCalendarDate(r.date)) continue;
      dated.push({ date: r.date, word: w.word });
    }
    const sardotCandidate =
      o.sardot !== null &&
      typeof o.sardot === 'object' &&
      !Array.isArray(o.sardot) &&
      typeof (o.sardot as { lat?: unknown }).lat === 'number' &&
      typeof (o.sardot as { lon?: unknown }).lon === 'number'
        ? { lat: (o.sardot as { lat: number }).lat, lon: (o.sardot as { lon: number }).lon }
        : null;
    const sardot =
      sardotCandidate && isValidSarnegLatLon(sardotCandidate.lat, sardotCandidate.lon)
        ? sardotCandidate
        : null;
    const dayLetter =
      typeof o.dayLetter === 'string' && /^[A-Za-z]$/.test(o.dayLetter.trim())
        ? o.dayLetter.trim().toUpperCase()
        : null;
    const dayNumber =
      typeof o.dayNumber === 'number' && Number.isFinite(o.dayNumber) ? o.dayNumber : null;
    const burnDate =
      typeof o.burnDate === 'string' && isValidUtcCalendarDate(o.burnDate) ? o.burnDate : null;
    return {
      primary,
      dated,
      burnDate,
      keepGridZoneInClear: o.keepGridZoneInClear === true,
      sendWithoutTag: o.sendWithoutTag === true,
      decodeUnmarked: o.decodeUnmarked === true,
      sardot,
      dayNumber,
      dayLetter,
    };
  } catch (e: unknown) {
    console.debug('[sarnegStore] parseBundle catch:', errLikeToLogString(e));
    return { ...EMPTY_BUNDLE };
  }
}

function bundleFromState(s: SarnegState): SarnegBundle {
  return {
    primary: s.primaryWord,
    dated: s.datedWords,
    burnDate: s.burnDate,
    keepGridZoneInClear: s.keepGridZoneInClear,
    sendWithoutTag: s.sendWithoutTag,
    decodeUnmarked: s.decodeUnmarked,
    sardot: s.sardotOrigin,
    dayNumber: s.dayNumber,
    dayLetter: s.dayLetter,
  };
}

function applyBundle(bundle: SarnegBundle): Partial<SarnegState> {
  return {
    primaryWord: bundle.primary,
    datedWords: bundle.dated,
    burnDate: bundle.burnDate,
    keepGridZoneInClear: bundle.keepGridZoneInClear,
    sendWithoutTag: bundle.sendWithoutTag,
    decodeUnmarked: bundle.decodeUnmarked,
    sardotOrigin: bundle.sardot,
    dayNumber: bundle.dayNumber,
    dayLetter: bundle.dayLetter,
  };
}

export interface SarnegState {
  hydrated: boolean;
  primaryWord: string | null;
  datedWords: SarnegDatedWord[];
  burnDate: string | null;
  keepGridZoneInClear: boolean;
  sendWithoutTag: boolean;
  decodeUnmarked: boolean;
  sardotOrigin: SarnegLatLon | null;
  dayNumber: number | null;
  dayLetter: string | null;
  wordRevealedUntilMs: number | null;
  isLicensedBlocked: boolean;
  hydrate: () => Promise<void>;
  setLicensedBlocked: (blocked: boolean) => void;
  setPrimaryWord: (word: string) => Promise<{ persistent: boolean } | undefined>;
  addDatedWord: (date: string, word: string) => Promise<{ persistent: boolean } | undefined>;
  removeDatedWord: (date: string) => Promise<void>;
  setOptions: (
    partial: Partial<
      Pick<SarnegState, 'keepGridZoneInClear' | 'sendWithoutTag' | 'decodeUnmarked' | 'burnDate'>
    >,
  ) => Promise<{ persistent: boolean } | undefined>;
  setSardotOrigin: (origin: SarnegLatLon | null) => Promise<{ persistent: boolean } | undefined>;
  setDayChallenge: (
    n: number | null,
    letter: string | null,
  ) => Promise<{ persistent: boolean } | undefined>;
  revealWord: (ms?: number) => void;
  forgetAll: () => Promise<void>;
  importShare: (
    text: string,
    opts?: { replaceConfirmed?: boolean },
  ) => Promise<{ ok: true; persistent: boolean } | { ok: false; needsConfirm?: boolean }>;
  /** Burn or prune dated words when the UTC day has moved. */
  refreshSarnegUtcDay: () => Promise<void>;
  exportShare: () => string | null;
  wordForNow: () => string | null;
  wordForTimestamp: (atMs: number) => string | null;
}

async function persistBundle(bundle: SarnegBundle): Promise<{ persistent: boolean }> {
  const empty =
    bundle.primary == null &&
    bundle.dated.length === 0 &&
    bundle.burnDate == null &&
    !bundle.keepGridZoneInClear &&
    !bundle.sendWithoutTag &&
    !bundle.decodeUnmarked &&
    bundle.sardot == null &&
    bundle.dayNumber == null &&
    bundle.dayLetter == null;
  if (empty) {
    await removeSecureSecret(SARNEG_BUNDLE_SECRET_KEY);
    return { persistent: true };
  }
  // Session-only is allowed but callers surface `persistent: false` (no plaintext fallback).
  return setSecureSecret(SARNEG_BUNDLE_SECRET_KEY, JSON.stringify(bundle));
}

function maybeBurn(get: () => SarnegState): boolean {
  const s = get();
  if (s.burnDate == null) return false;
  const today = utcDateString(Date.now());
  return today > s.burnDate;
}

/** Serialize mutations so failed I/O never leaves a newer unpublished edit behind. */
let mutationChain: Promise<unknown> = Promise.resolve();
/** Bumped by forgetAll to invalidate in-flight saves requested before Forget. */
let bundleEpoch = 0;

function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(task, task);
  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function enqueueBundleMutation<T>(task: (epoch: number) => Promise<T>): Promise<T | undefined> {
  const epoch = bundleEpoch;
  return enqueueMutation(async () => {
    if (bundleEpoch !== epoch) return undefined;
    return task(epoch);
  });
}

function datedWordsChanged(
  before: readonly SarnegDatedWord[],
  after: readonly SarnegDatedWord[],
): boolean {
  if (before.length !== after.length) return true;
  return after.some((d, i) => d.date !== before[i]?.date || d.word !== before[i]?.word);
}

let sarnegUtcDayTimer: ReturnType<typeof setTimeout> | null = null;

function clearSarnegUtcDayTimer(): void {
  if (sarnegUtcDayTimer != null) {
    clearTimeout(sarnegUtcDayTimer);
    sarnegUtcDayTimer = null;
  }
}

function scheduleSarnegUtcDayTimer(): void {
  clearSarnegUtcDayTimer();
  const now = Date.now();
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  const delay = Math.max(1_000, next.getTime() - now);
  sarnegUtcDayTimer = setTimeout(() => {
    sarnegUtcDayTimer = null;
    void useSarnegStore
      .getState()
      .refreshSarnegUtcDay()
      .finally(() => {
        if (useSarnegStore.getState().hydrated) scheduleSarnegUtcDayTimer();
      });
  }, delay);
}

export const useSarnegStore = create<SarnegState>((set, get) => ({
  hydrated: false,
  primaryWord: null,
  datedWords: [],
  burnDate: null,
  keepGridZoneInClear: false,
  sendWithoutTag: false,
  decodeUnmarked: false,
  sardotOrigin: null,
  dayNumber: null,
  dayLetter: null,
  wordRevealedUntilMs: null,
  isLicensedBlocked: false,

  hydrate: async () => {
    const bundle = parseBundle(getCachedSecureSecret(SARNEG_BUNDLE_SECRET_KEY));
    const dated = prunePastDatedWords(bundle.dated);
    const pruned = { ...bundle, dated };
    set({ ...applyBundle(pruned), hydrated: true });
    scheduleSarnegUtcDayTimer();
    if (maybeBurn(get)) {
      await get().forgetAll();
      return;
    }
    if (datedWordsChanged(bundle.dated, dated)) {
      await persistBundle(bundleFromState(get()));
    }
  },

  setLicensedBlocked: (blocked) => {
    set({ isLicensedBlocked: blocked });
  },

  setPrimaryWord: async (word) => {
    const v = validateSarnegWord(word);
    if (!v.ok) throw new Error(`sarneg setPrimaryWord: ${v.reason}`);
    return enqueueBundleMutation(async (epoch) => {
      const next = { ...bundleFromState(get()), primary: v.word };
      const saved = await persistBundle(next);
      if (bundleEpoch !== epoch) return saved;
      set({ primaryWord: v.word });
      return saved;
    });
  },

  addDatedWord: async (date, word) => {
    if (!isValidUtcCalendarDate(date)) throw new Error('sarneg addDatedWord: bad date');
    if (date < utcDateString(Date.now())) throw new Error('sarneg addDatedWord: date before today');
    const v = validateSarnegWord(word);
    if (!v.ok) throw new Error(`sarneg addDatedWord: ${v.reason}`);
    return enqueueBundleMutation(async (epoch) => {
      const dated = prunePastDatedWords([
        ...get().datedWords.filter((d) => d.date !== date),
        { date, word: v.word },
      ]);
      const next = { ...bundleFromState(get()), dated };
      const saved = await persistBundle(next);
      if (bundleEpoch !== epoch) return saved;
      set({ datedWords: dated });
      return saved;
    });
  },

  removeDatedWord: async (date) => {
    await enqueueBundleMutation(async (epoch) => {
      const dated = get().datedWords.filter((d) => d.date !== date);
      const next = { ...bundleFromState(get()), dated };
      await persistBundle(next);
      if (bundleEpoch !== epoch) return;
      set({ datedWords: dated });
    });
  },

  setOptions: async (partial) => {
    return enqueueBundleMutation(async (epoch) => {
      const next: SarnegBundle = {
        ...bundleFromState(get()),
        keepGridZoneInClear: partial.keepGridZoneInClear ?? get().keepGridZoneInClear,
        sendWithoutTag: partial.sendWithoutTag ?? get().sendWithoutTag,
        decodeUnmarked: partial.decodeUnmarked ?? get().decodeUnmarked,
        burnDate: partial.burnDate !== undefined ? partial.burnDate : get().burnDate,
      };
      if (next.burnDate != null && !isValidUtcCalendarDate(next.burnDate)) {
        throw new Error('sarneg setOptions: bad burnDate');
      }
      if (next.burnDate != null && next.burnDate < utcDateString(Date.now())) {
        throw new Error('sarneg setOptions: burnDate before today');
      }
      const saved = await persistBundle(next);
      if (bundleEpoch !== epoch) return saved;
      set({
        keepGridZoneInClear: next.keepGridZoneInClear,
        sendWithoutTag: next.sendWithoutTag,
        decodeUnmarked: next.decodeUnmarked,
        burnDate: next.burnDate,
      });
      return saved;
    });
  },

  setSardotOrigin: async (origin) => {
    if (origin != null && !isValidSarnegLatLon(origin.lat, origin.lon)) {
      throw new Error('sarneg setSardotOrigin: invalid coordinates');
    }
    return enqueueBundleMutation(async (epoch) => {
      const next = { ...bundleFromState(get()), sardot: origin };
      const saved = await persistBundle(next);
      if (bundleEpoch !== epoch) return saved;
      set({ sardotOrigin: origin });
      return saved;
    });
  },

  setDayChallenge: async (n, letter) => {
    const trimmed = letter?.trim() ?? '';
    if (trimmed !== '' && !/^[A-Za-z]$/.test(trimmed)) {
      throw new Error('sarneg setDayChallenge: bad letter');
    }
    const dayLetter = trimmed === '' ? null : trimmed.toUpperCase();
    const dayNumber = n != null && Number.isFinite(n) ? n : null;
    return enqueueBundleMutation(async (epoch) => {
      const next = { ...bundleFromState(get()), dayNumber, dayLetter };
      const saved = await persistBundle(next);
      if (bundleEpoch !== epoch) return saved;
      set({ dayNumber, dayLetter });
      return saved;
    });
  },

  refreshSarnegUtcDay: async () => {
    if (!get().hydrated) return;
    if (maybeBurn(get)) {
      await get().forgetAll();
      return;
    }
    const before = get().datedWords;
    const dated = prunePastDatedWords(before);
    if (!datedWordsChanged(before, dated)) return;
    await enqueueBundleMutation(async (epoch) => {
      const latest = prunePastDatedWords(get().datedWords);
      const next = { ...bundleFromState(get()), dated: latest };
      await persistBundle(next);
      if (bundleEpoch !== epoch) return;
      set({ datedWords: latest });
    });
  },

  revealWord: (ms = WORD_REVEAL_MS) => {
    set({ wordRevealedUntilMs: Date.now() + ms });
  },

  forgetAll: async () => {
    // Clear memory first so words stay unavailable even if disk removal fails.
    set({
      ...applyBundle({ ...EMPTY_BUNDLE }),
      wordRevealedUntilMs: null,
    });
    // Invalidate in-flight saves that captured the prior epoch; post-forget saves keep theirs.
    bundleEpoch += 1;
    await enqueueMutation(async () => {
      set({
        ...applyBundle({ ...EMPTY_BUNDLE }),
        wordRevealedUntilMs: null,
      });
      await removeSecureSecret(SARNEG_BUNDLE_SECRET_KEY);
    });
  },

  importShare: async (text, opts) => {
    const parsed = parseSarnegShare(text);
    if (!parsed) return { ok: false as const };
    const current = get().primaryWord;
    if (current != null && current !== parsed.primary && opts?.replaceConfirmed !== true) {
      return { ok: false as const, needsConfirm: true as const };
    }
    const epoch = bundleEpoch;
    return enqueueMutation(async () => {
      if (bundleEpoch !== epoch) return { ok: false as const };
      const dated = prunePastDatedWords(parsed.dated);
      const next = { ...bundleFromState(get()), primary: parsed.primary, dated };
      const { persistent } = await persistBundle(next);
      if (bundleEpoch !== epoch) return { ok: false as const };
      set({
        primaryWord: parsed.primary,
        datedWords: dated,
      });
      return { ok: true as const, persistent };
    });
  },

  exportShare: () => {
    const s = get();
    if (s.primaryWord == null) return null;
    try {
      return serializeSarnegShare(s.primaryWord, s.datedWords);
    } catch (e: unknown) {
      console.debug('[sarnegStore] exportShare catch:', errLikeToLogString(e));
      return null;
    }
  },

  wordForNow: () => {
    const s = get();
    return resolveWordForTimestamp(s.primaryWord, s.datedWords, Date.now());
  },

  wordForTimestamp: (atMs) => {
    const s = get();
    return resolveWordForTimestamp(s.primaryWord, s.datedWords, atMs);
  },
}));

/** Apply a parsed bundle in tests without touching secure storage. */
export function __resetSarnegStoreForTests(bundle: Partial<SarnegBundle> = {}): void {
  clearSarnegUtcDayTimer();
  useSarnegStore.setState({
    ...applyBundle({ ...EMPTY_BUNDLE, ...bundle }),
    hydrated: true,
    wordRevealedUntilMs: null,
    isLicensedBlocked: false,
  });
}
