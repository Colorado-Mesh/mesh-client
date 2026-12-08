import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  prunePastDatedWords,
  resolveWordForTimestamp,
  utcDateString,
} from '@/renderer/lib/sarneg/codec';
import { parseSarnegShare, serializeSarnegShare } from '@/renderer/lib/sarneg/shareFormat';
import type { SarnegDatedWord, SarnegLatLon } from '@/renderer/lib/sarneg/types';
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
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue;
      dated.push({ date: r.date, word: w.word });
    }
    const sardot =
      o.sardot !== null &&
      typeof o.sardot === 'object' &&
      !Array.isArray(o.sardot) &&
      typeof (o.sardot as { lat?: unknown }).lat === 'number' &&
      typeof (o.sardot as { lon?: unknown }).lon === 'number' &&
      Number.isFinite((o.sardot as { lat: number }).lat) &&
      Number.isFinite((o.sardot as { lon: number }).lon)
        ? { lat: (o.sardot as { lat: number }).lat, lon: (o.sardot as { lon: number }).lon }
        : null;
    const dayLetter =
      typeof o.dayLetter === 'string' && /^[A-Za-z]$/.test(o.dayLetter.trim())
        ? o.dayLetter.trim().toUpperCase()
        : null;
    const dayNumber =
      typeof o.dayNumber === 'number' && Number.isFinite(o.dayNumber) ? o.dayNumber : null;
    const burnDate =
      typeof o.burnDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.burnDate) ? o.burnDate : null;
    return {
      primary,
      dated: prunePastDatedWords(dated),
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
  setPrimaryWord: (word: string) => Promise<void>;
  addDatedWord: (date: string, word: string) => Promise<void>;
  removeDatedWord: (date: string) => Promise<void>;
  setOptions: (
    partial: Partial<
      Pick<SarnegState, 'keepGridZoneInClear' | 'sendWithoutTag' | 'decodeUnmarked' | 'burnDate'>
    >,
  ) => Promise<void>;
  setSardotOrigin: (origin: SarnegLatLon | null) => Promise<void>;
  setDayChallenge: (n: number | null, letter: string | null) => Promise<void>;
  revealWord: (ms?: number) => void;
  forgetAll: () => Promise<void>;
  importShare: (text: string) => Promise<{ ok: true } | { ok: false }>;
  exportShare: () => string | null;
  wordForNow: () => string | null;
  wordForTimestamp: (atMs: number) => string | null;
}

async function persistBundle(state: SarnegState): Promise<void> {
  const bundle = bundleFromState(state);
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
    return;
  }
  await setSecureSecret(SARNEG_BUNDLE_SECRET_KEY, JSON.stringify(bundle));
}

function maybeBurn(get: () => SarnegState): boolean {
  const s = get();
  if (s.burnDate == null) return false;
  const today = utcDateString(Date.now());
  return today > s.burnDate;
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
    set({ ...applyBundle(bundle), hydrated: true });
    if (maybeBurn(get)) {
      await get().forgetAll();
    }
  },

  setLicensedBlocked: (blocked) => {
    set({ isLicensedBlocked: blocked });
  },

  setPrimaryWord: async (word) => {
    const v = validateSarnegWord(word);
    if (!v.ok) throw new Error(`sarneg setPrimaryWord: ${v.reason}`);
    set({ primaryWord: v.word });
    await persistBundle(get());
  },

  addDatedWord: async (date, word) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('sarneg addDatedWord: bad date');
    const v = validateSarnegWord(word);
    if (!v.ok) throw new Error(`sarneg addDatedWord: ${v.reason}`);
    const dated = prunePastDatedWords([
      ...get().datedWords.filter((d) => d.date !== date),
      { date, word: v.word },
    ]);
    set({ datedWords: dated });
    await persistBundle(get());
  },

  removeDatedWord: async (date) => {
    set({ datedWords: get().datedWords.filter((d) => d.date !== date) });
    await persistBundle(get());
  },

  setOptions: async (partial) => {
    set({
      keepGridZoneInClear: partial.keepGridZoneInClear ?? get().keepGridZoneInClear,
      sendWithoutTag: partial.sendWithoutTag ?? get().sendWithoutTag,
      decodeUnmarked: partial.decodeUnmarked ?? get().decodeUnmarked,
      burnDate: partial.burnDate !== undefined ? partial.burnDate : get().burnDate,
    });
    await persistBundle(get());
    if (maybeBurn(get)) {
      await get().forgetAll();
    }
  },

  setSardotOrigin: async (origin) => {
    set({ sardotOrigin: origin });
    await persistBundle(get());
  },

  setDayChallenge: async (n, letter) => {
    const dayLetter =
      letter == null || letter.trim() === ''
        ? null
        : /^[A-Za-z]$/.test(letter.trim())
          ? letter.trim().toUpperCase()
          : null;
    set({
      dayNumber: n != null && Number.isFinite(n) ? n : null,
      dayLetter,
    });
    await persistBundle(get());
  },

  revealWord: (ms = WORD_REVEAL_MS) => {
    set({ wordRevealedUntilMs: Date.now() + ms });
  },

  forgetAll: async () => {
    set({
      ...applyBundle({ ...EMPTY_BUNDLE }),
      wordRevealedUntilMs: null,
    });
    try {
      await removeSecureSecret(SARNEG_BUNDLE_SECRET_KEY);
    } catch (e: unknown) {
      console.debug('[sarnegStore] forgetAll catch:', errLikeToLogString(e));
    }
  },

  importShare: async (text) => {
    const parsed = parseSarnegShare(text);
    if (!parsed) return { ok: false as const };
    set({
      primaryWord: parsed.primary,
      datedWords: prunePastDatedWords(parsed.dated),
    });
    await persistBundle(get());
    return { ok: true as const };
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
  useSarnegStore.setState({
    ...applyBundle({ ...EMPTY_BUNDLE, ...bundle }),
    hydrated: true,
    wordRevealedUntilMs: null,
    isLicensedBlocked: false,
  });
}
