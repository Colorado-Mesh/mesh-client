import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import QrCodeImage from '@/renderer/components/QrCodeImage';
import { useToast } from '@/renderer/components/Toast';
import { buttonClassName } from '@/renderer/components/ui/Button';
import { INPUT_CLASS } from '@/renderer/components/ui/formClasses';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { DetailsChevron } from '@/renderer/lib/icons/detailsChevron';
import { utcDateString } from '@/renderer/lib/sarneg/codec';
import { letterChallengeOk, replyForChallenge } from '@/renderer/lib/sarneg/dayChallenge';
import { isValidUtcCalendarDate } from '@/renderer/lib/sarneg/shareFormat';
import { isValidSarnegLatLon } from '@/renderer/lib/sarneg/types';
import { isWeakSarnegWord, randomSarnegWord, validateSarnegWord } from '@/renderer/lib/sarneg/word';
import { readClipboardText, writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useSarnegStore } from '@/renderer/stores/sarnegStore';

/** Clipboard clear ownership — only the latest copy may clear its own value. */
let sarnegShareClipboardEpoch = 0;
let sarnegShareClipboardTimer: number | null = null;
let sarnegShareClipboardText: string | null = null;

function cancelSarnegShareClipboardTimer(): void {
  if (sarnegShareClipboardTimer != null) {
    window.clearTimeout(sarnegShareClipboardTimer);
    sarnegShareClipboardTimer = null;
  }
  sarnegShareClipboardEpoch += 1;
}

async function clearSarnegShareClipboardIfMatch(): Promise<void> {
  const expected = sarnegShareClipboardText;
  if (!expected) return;
  const current = await readClipboardText().catch((err: unknown) => {
    console.debug('[SarnegSettingsSection] clipboard read catch: ' + errLikeToLogString(err));
    return null;
  });
  if (current !== expected) return;
  sarnegShareClipboardText = null;
  await writeClipboardText('').catch((err: unknown) => {
    console.debug('[SarnegSettingsSection] clipboard clear catch: ' + errLikeToLogString(err));
  });
}

export interface SarnegSettingsSectionProps {
  isLicensed: boolean;
  resolveShareLocation?: () => Promise<{ lat: number; lon: number } | null>;
  composeEnabled: boolean;
  onComposeEnabledChange: (enabled: boolean) => void;
  incidentAutoDecode: boolean;
  onIncidentAutoDecodeChange: (enabled: boolean) => void;
}

export function SarnegSettingsSection({
  isLicensed,
  resolveShareLocation,
  composeEnabled,
  onComposeEnabledChange,
  incidentAutoDecode,
  onIncidentAutoDecodeChange,
}: SarnegSettingsSectionProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const idBase = useId();
  const hydrated = useSarnegStore((s) => s.hydrated);
  const primaryWord = useSarnegStore((s) => s.primaryWord);
  const datedWords = useSarnegStore((s) => s.datedWords);
  const burnDate = useSarnegStore((s) => s.burnDate);
  const keepGridZoneInClear = useSarnegStore((s) => s.keepGridZoneInClear);
  const sendWithoutTag = useSarnegStore((s) => s.sendWithoutTag);
  const decodeUnmarked = useSarnegStore((s) => s.decodeUnmarked);
  const sardotOrigin = useSarnegStore((s) => s.sardotOrigin);
  const dayNumber = useSarnegStore((s) => s.dayNumber);
  const dayLetter = useSarnegStore((s) => s.dayLetter);
  const wordRevealedUntilMs = useSarnegStore((s) => s.wordRevealedUntilMs);
  const hydrate = useSarnegStore((s) => s.hydrate);
  const setLicensedBlocked = useSarnegStore((s) => s.setLicensedBlocked);
  const setPrimaryWord = useSarnegStore((s) => s.setPrimaryWord);
  const addDatedWord = useSarnegStore((s) => s.addDatedWord);
  const removeDatedWord = useSarnegStore((s) => s.removeDatedWord);
  const setOptions = useSarnegStore((s) => s.setOptions);
  const setSardotOrigin = useSarnegStore((s) => s.setSardotOrigin);
  const setDayChallenge = useSarnegStore((s) => s.setDayChallenge);
  const revealWord = useSarnegStore((s) => s.revealWord);
  const forgetAll = useSarnegStore((s) => s.forgetAll);
  const importShare = useSarnegStore((s) => s.importShare);
  const exportShare = useSarnegStore((s) => s.exportShare);

  const [wordDraft, setWordDraft] = useState('');
  const [datedDate, setDatedDate] = useState('');
  const [datedWord, setDatedWord] = useState('');
  const [sharePaste, setSharePaste] = useState('');
  const [coordsDraft, setCoordsDraft] = useState('');
  const [dayNumberDraft, setDayNumberDraft] = useState('');
  const [dayLetterDraft, setDayLetterDraft] = useState('');
  const [challengeDraft, setChallengeDraft] = useState('');
  const [offeredLetter, setOfferedLetter] = useState('');
  const [burnDraft, setBurnDraft] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const dayNumberTouchedRef = useRef(false);
  const dayLetterTouchedRef = useRef(false);
  const burnTouchedRef = useRef(false);

  useEffect(() => {
    if (!hydrated) {
      void hydrate();
    } else {
      void useSarnegStore.getState().refreshSarnegUtcDay();
    }
    const syncNow = () => {
      setNowMs(Date.now());
    };
    const onVisibility = () => {
      if (!document.hidden) syncNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncNow);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncNow);
    };
  }, [hydrate, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    if (!dayNumberTouchedRef.current) {
      setDayNumberDraft(dayNumber == null ? '' : String(dayNumber));
    }
    if (!dayLetterTouchedRef.current) {
      setDayLetterDraft(dayLetter ?? '');
    }
    if (!burnTouchedRef.current) {
      setBurnDraft(burnDate ?? '');
    }
  }, [burnDate, dayLetter, dayNumber, hydrated]);

  useEffect(() => {
    setLicensedBlocked(isLicensed);
  }, [isLicensed, setLicensedBlocked]);

  const revealed = wordRevealedUntilMs != null && wordRevealedUntilMs > nowMs;
  useEffect(() => {
    if (wordRevealedUntilMs == null) return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => {
      window.clearInterval(id);
    };
  }, [wordRevealedUntilMs]);

  const shareText = exportShare();

  const wordErrorKey = useCallback((reason: string) => {
    if (reason === 'length') return 'sarneg.word.invalidLength';
    if (reason === 'duplicate') return 'sarneg.word.invalidDuplicate';
    return 'sarneg.word.invalidNonLetter';
  }, []);

  const saveWord = async (raw: string) => {
    const v = validateSarnegWord(raw);
    if (!v.ok) {
      addToast(t(wordErrorKey(v.reason)), 'error');
      return;
    }
    try {
      const saved = await setPrimaryWord(v.word);
      if (!saved) return;
      setWordDraft('');
      if (saved.persistent) addToast(t('sarneg.word.saved'), 'success');
      else addToast(t('sarneg.share.importSessionOnly'), 'warning');
    } catch (e: unknown) {
      console.debug('[SarnegSettingsSection] setPrimaryWord catch:', errLikeToLogString(e));
      addToast(t('sarneg.storageFailed'), 'error');
    }
  };

  const disabled = isLicensed;

  return (
    <details className="group rounded-lg border border-red-900/40 bg-red-950/10">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-4 py-3 hover:bg-red-950/30 [&::-webkit-details-marker]:hidden">
        <h3 className="text-sm font-semibold text-red-200">{t('sarneg.section.title')}</h3>
        <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-3 border-t border-red-900/40 px-4 pt-3 pb-4">
        <p className="text-muted text-xs leading-relaxed">{t('sarneg.section.hint')}</p>

        <details className="border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 cursor-pointer px-3 py-2 text-sm">
            {t('sarneg.notEncryption.title')}
          </summary>
          <p className="text-muted border-ink-700/60 border-t px-3 py-2 text-xs leading-relaxed">
            {t('sarneg.notEncryption.body')}
          </p>
        </details>

        {isLicensed ? (
          <p className="rounded-lg border border-orange-800/50 bg-orange-950/30 px-3 py-2 text-xs text-orange-100">
            {t('sarneg.licensedDisabled')}
          </p>
        ) : null}

        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.chat.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-3 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.compose" className="space-y-1">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id={`${idBase}-composeEnabled`}
                  checked={composeEnabled}
                  aria-label={t('sarneg.composeEnabled.label')}
                  className="accent-brand-green h-4 w-4 rounded"
                  onChange={(e) => {
                    onComposeEnabledChange(e.target.checked);
                  }}
                />
                <label
                  htmlFor={`${idBase}-composeEnabled`}
                  className="text-ink-300 cursor-pointer text-sm"
                >
                  {t('sarneg.composeEnabled.label')}
                </label>
              </div>
              <p className="text-muted pl-7 text-xs">{t('sarneg.composeEnabled.hint')}</p>
            </div>

            <div data-setting-anchor="app.sarneg.incidentAutoDecode" className="space-y-1">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id={`${idBase}-incidentAutoDecode`}
                  checked={incidentAutoDecode}
                  aria-label={t('sarneg.incidentAutoDecode.label')}
                  className="accent-brand-green h-4 w-4 rounded"
                  onChange={(e) => {
                    onIncidentAutoDecodeChange(e.target.checked);
                  }}
                />
                <label
                  htmlFor={`${idBase}-incidentAutoDecode`}
                  className="text-ink-300 cursor-pointer text-sm"
                >
                  {t('sarneg.incidentAutoDecode.label')}
                </label>
              </div>
              <p className="text-muted pl-7 text-xs">{t('sarneg.incidentAutoDecode.hint')}</p>
            </div>

            <div data-setting-anchor="app.sarneg.decodeUnmarked" className="space-y-1">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id={`${idBase}-decodeUnmarked`}
                  checked={decodeUnmarked}
                  aria-label={t('sarneg.options.decodeUnmarked')}
                  className="accent-brand-green h-4 w-4 rounded"
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    void setOptions({ decodeUnmarked: enabled })
                      .then((saved) => {
                        if (saved && !saved.persistent) {
                          addToast(t('sarneg.share.importSessionOnly'), 'warning');
                        }
                      })
                      .catch((err: unknown) => {
                        console.debug(
                          '[SarnegSettingsSection] setOptions catch: ' + errLikeToLogString(err),
                        );
                        addToast(t('sarneg.storageFailed'), 'error');
                      });
                  }}
                />
                <label
                  htmlFor={`${idBase}-decodeUnmarked`}
                  className="text-ink-300 cursor-pointer text-sm"
                >
                  {t('sarneg.options.decodeUnmarked')}
                </label>
              </div>
              <p className="text-muted pl-7 text-xs">{t('sarneg.options.decodeUnmarkedHint')}</p>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.word.label')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.word" className="space-y-2">
              <label htmlFor={`${idBase}-word`} className="text-ink-300 text-sm">
                {t('sarneg.word.label')}
              </label>
              <p className="text-muted font-mono text-sm">
                {primaryWord == null
                  ? t('sarneg.word.noneSet')
                  : revealed
                    ? primaryWord
                    : '••••••••••'}
              </p>
              {primaryWord != null && isWeakSarnegWord(primaryWord) ? (
                <p className="text-xs text-orange-300" role="status">
                  {t('sarneg.word.weakWarning')}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled || primaryWord == null}
                  aria-label={revealed ? t('sarneg.word.hide') : t('sarneg.word.show')}
                  onClick={() => {
                    if (revealed) useSarnegStore.setState({ wordRevealedUntilMs: null });
                    else revealWord();
                  }}
                >
                  {revealed ? t('sarneg.word.hide') : t('sarneg.word.show')}
                </button>
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.word.random')}
                  onClick={() => {
                    void saveWord(randomSarnegWord());
                  }}
                >
                  {t('sarneg.word.random')}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  id={`${idBase}-word`}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={disabled}
                  value={wordDraft}
                  placeholder={t('sarneg.word.placeholder')}
                  aria-label={t('sarneg.word.label')}
                  onChange={(e) => {
                    setWordDraft(e.target.value);
                  }}
                  className={`${INPUT_CLASS} max-w-xs`}
                />
                <button
                  type="button"
                  className={buttonClassName('primary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.word.set')}
                  onClick={() => {
                    void saveWord(wordDraft);
                  }}
                >
                  {t('sarneg.word.set')}
                </button>
              </div>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.dated.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div className="space-y-2">
              {datedWords.length === 0 ? (
                <p className="text-muted text-xs">{t('sarneg.dated.empty')}</p>
              ) : (
                <ul className="space-y-1">
                  {datedWords.map((d) => (
                    <li key={d.date} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="text-ink-200 font-mono">
                        {d.date} = {revealed ? d.word : '••••••••••'}
                      </span>
                      <button
                        type="button"
                        className={buttonClassName('secondary', 'sm')}
                        disabled={disabled}
                        aria-label={t('sarneg.dated.remove', { date: d.date })}
                        onClick={() => {
                          void removeDatedWord(d.date);
                        }}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <input
                  type="date"
                  disabled={disabled}
                  value={datedDate}
                  aria-label={t('sarneg.dated.date')}
                  onChange={(e) => {
                    setDatedDate(e.target.value);
                  }}
                  className={INPUT_CLASS}
                />
                <input
                  type="text"
                  disabled={disabled}
                  value={datedWord}
                  placeholder={t('sarneg.word.placeholder')}
                  aria-label={t('sarneg.word.label')}
                  onChange={(e) => {
                    setDatedWord(e.target.value);
                  }}
                  className={`${INPUT_CLASS} max-w-xs`}
                />
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.dated.add')}
                  onClick={() => {
                    if (!isValidUtcCalendarDate(datedDate)) {
                      addToast(t('sarneg.dated.needDate'), 'error');
                      return;
                    }
                    const v = validateSarnegWord(datedWord);
                    if (!v.ok) {
                      addToast(t(wordErrorKey(v.reason)), 'error');
                      return;
                    }
                    if (datedDate < utcDateString(Date.now())) {
                      addToast(t('sarneg.dated.pastDate'), 'error');
                      return;
                    }
                    void addDatedWord(datedDate, v.word)
                      .then((saved) => {
                        if (!saved) return;
                        setDatedWord('');
                        setDatedDate('');
                        if (!saved.persistent) {
                          addToast(t('sarneg.share.importSessionOnly'), 'warning');
                        }
                      })
                      .catch((err: unknown) => {
                        console.debug(
                          '[SarnegSettingsSection] addDatedWord catch: ' + errLikeToLogString(err),
                        );
                        const message = err instanceof Error ? err.message : '';
                        addToast(
                          t(
                            message.includes('before today')
                              ? 'sarneg.dated.pastDate'
                              : 'sarneg.storageFailed',
                          ),
                          'error',
                        );
                      });
                  }}
                >
                  {t('sarneg.dated.add')}
                </button>
              </div>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.dayChallenge.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.dayChallenge" className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <input
                  type="number"
                  disabled={disabled}
                  value={dayNumberDraft}
                  aria-label={t('sarneg.dayChallenge.number')}
                  placeholder={t('sarneg.dayChallenge.number')}
                  onChange={(e) => {
                    dayNumberTouchedRef.current = true;
                    setDayNumberDraft(e.target.value);
                  }}
                  className={`${INPUT_CLASS} w-28`}
                />
                <input
                  type="text"
                  disabled={disabled}
                  value={dayLetterDraft}
                  maxLength={1}
                  aria-label={t('sarneg.dayChallenge.letter')}
                  placeholder={t('sarneg.dayChallenge.letter')}
                  onChange={(e) => {
                    dayLetterTouchedRef.current = true;
                    setDayLetterDraft(e.target.value);
                  }}
                  className={`${INPUT_CLASS} w-16`}
                />
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.dayChallenge.save')}
                  onClick={() => {
                    const letter = dayLetterDraft.trim();
                    if (letter !== '' && !/^[A-Za-z]$/.test(letter)) {
                      addToast(t('sarneg.dayChallenge.invalidLetter'), 'error');
                      return;
                    }
                    const n = dayNumberDraft.trim() === '' ? null : Number(dayNumberDraft);
                    void setDayChallenge(n, letter === '' ? null : letter).catch((err: unknown) => {
                      console.debug(
                        '[SarnegSettingsSection] setDayChallenge catch: ' + errLikeToLogString(err),
                      );
                      const message = err instanceof Error ? err.message : '';
                      addToast(
                        t(
                          message.includes('bad letter')
                            ? 'sarneg.dayChallenge.invalidLetter'
                            : 'sarneg.storageFailed',
                        ),
                        'error',
                      );
                    });
                  }}
                >
                  {t('sarneg.dayChallenge.save')}
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor={`${idBase}-challenge`} className="text-ink-300 text-sm">
                    {t('sarneg.dayChallenge.challenge')}
                  </label>
                  <input
                    id={`${idBase}-challenge`}
                    type="number"
                    disabled={disabled || dayNumber == null}
                    value={challengeDraft}
                    aria-label={t('sarneg.dayChallenge.challenge')}
                    onChange={(e) => {
                      setChallengeDraft(e.target.value);
                    }}
                    className={`${INPUT_CLASS} w-28`}
                  />
                </div>
                {dayNumber != null &&
                challengeDraft.trim() !== '' &&
                Number.isFinite(Number(challengeDraft)) ? (
                  <p className="text-ink-200 text-sm">
                    {t('sarneg.dayChallenge.reply')}:{' '}
                    {replyForChallenge(dayNumber, Number(challengeDraft))}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <input
                  type="text"
                  disabled={disabled || dayLetter == null}
                  value={offeredLetter}
                  maxLength={1}
                  aria-label={t('sarneg.dayChallenge.letterCheck')}
                  placeholder={t('sarneg.dayChallenge.letterCheck')}
                  onChange={(e) => {
                    setOfferedLetter(e.target.value);
                  }}
                  className={`${INPUT_CLASS} w-16`}
                />
                {dayLetter != null && offeredLetter.trim() !== '' ? (
                  <p className="text-ink-200 text-sm">
                    {letterChallengeOk(dayLetter, offeredLetter)
                      ? t('sarneg.dayChallenge.letterOk')
                      : t('sarneg.dayChallenge.letterBad')}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.options.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.options" className="space-y-2">
              <div className="space-y-1">
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    id={`${idBase}-keepGridZoneInClear`}
                    checked={keepGridZoneInClear}
                    disabled={disabled}
                    aria-label={t('sarneg.options.keepGridZoneInClear')}
                    className="accent-brand-green h-4 w-4 rounded"
                    onChange={(e) => {
                      void setOptions({ keepGridZoneInClear: e.target.checked });
                    }}
                  />
                  <label
                    htmlFor={`${idBase}-keepGridZoneInClear`}
                    className="text-ink-300 cursor-pointer text-sm"
                  >
                    {t('sarneg.options.keepGridZoneInClear')}
                  </label>
                </div>
                <p className="text-muted pl-7 text-xs">
                  {t('sarneg.options.keepGridZoneInClearHint')}
                </p>
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    id={`${idBase}-sendWithoutTag`}
                    checked={sendWithoutTag}
                    disabled={disabled}
                    aria-label={t('sarneg.options.sendWithoutTag')}
                    className="accent-brand-green h-4 w-4 rounded"
                    onChange={(e) => {
                      void setOptions({ sendWithoutTag: e.target.checked });
                    }}
                  />
                  <label
                    htmlFor={`${idBase}-sendWithoutTag`}
                    className="text-ink-300 cursor-pointer text-sm"
                  >
                    {t('sarneg.options.sendWithoutTag')}
                  </label>
                </div>
                <p className="text-muted pl-7 text-xs">{t('sarneg.options.sendWithoutTagHint')}</p>
              </div>
              <label htmlFor={`${idBase}-burn`} className="text-ink-300 text-sm">
                {t('sarneg.options.burnDate')}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id={`${idBase}-burn`}
                  type="date"
                  disabled={disabled}
                  value={burnDraft}
                  aria-label={t('sarneg.options.burnDate')}
                  onChange={(e) => {
                    burnTouchedRef.current = true;
                    setBurnDraft(e.target.value);
                  }}
                  className={INPUT_CLASS}
                />
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.options.burnDateSave')}
                  onClick={() => {
                    const next = burnDraft.trim() === '' ? null : burnDraft;
                    if (next != null && next < utcDateString(Date.now())) {
                      addToast(t('sarneg.options.burnDatePast'), 'error');
                      return;
                    }
                    void setOptions({ burnDate: next }).catch((err: unknown) => {
                      console.debug(
                        '[SarnegSettingsSection] setOptions burn catch: ' + errLikeToLogString(err),
                      );
                      const message = err instanceof Error ? err.message : '';
                      addToast(
                        t(
                          message.includes('before today')
                            ? 'sarneg.options.burnDatePast'
                            : 'sarneg.storageFailed',
                        ),
                        'error',
                      );
                    });
                  }}
                >
                  {t('sarneg.options.burnDateSave')}
                </button>
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled || burnDate == null}
                  aria-label={t('sarneg.options.burnDateClear')}
                  onClick={() => {
                    burnTouchedRef.current = true;
                    setBurnDraft('');
                    void setOptions({ burnDate: null });
                  }}
                >
                  {t('sarneg.options.burnDateClear')}
                </button>
              </div>
              <p className="text-muted text-xs">
                {t('sarneg.options.utcToday', { date: utcDateString(nowMs) })}
              </p>
              <p className="text-muted text-xs">{t('sarneg.options.burnDateHint')}</p>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.sardot.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.sardot" className="space-y-2">
              <p className="text-muted text-xs">{t('sarneg.sardot.hint')}</p>
              <p className="text-ink-200 font-mono text-sm">
                {sardotOrigin
                  ? `${sardotOrigin.lat.toFixed(5)}, ${sardotOrigin.lon.toFixed(5)}`
                  : t('sarneg.sardot.none')}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled || !resolveShareLocation}
                  aria-label={t('sarneg.sardot.setFromPosition')}
                  onClick={() => {
                    if (!resolveShareLocation) return;
                    void resolveShareLocation().then((pos) => {
                      if (!pos) {
                        addToast(t('sarneg.sardot.needPosition'), 'warning');
                        return;
                      }
                      void setSardotOrigin(pos).then((saved) => {
                        if (saved && !saved.persistent) {
                          addToast(t('sarneg.share.importSessionOnly'), 'warning');
                          return;
                        }
                        addToast(t('sarneg.sardot.setOk'), 'success');
                      });
                    });
                  }}
                >
                  {t('sarneg.sardot.setFromPosition')}
                </button>
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled || sardotOrigin == null}
                  aria-label={t('sarneg.sardot.clear')}
                  onClick={() => {
                    void setSardotOrigin(null);
                  }}
                >
                  {t('sarneg.sardot.clear')}
                </button>
              </div>
              <label htmlFor={`${idBase}-coords`} className="text-ink-300 text-sm">
                {t('sarneg.sardot.coords')}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id={`${idBase}-coords`}
                  type="text"
                  disabled={disabled}
                  value={coordsDraft}
                  placeholder="40.01, -105.27"
                  aria-label={t('sarneg.sardot.coords')}
                  onChange={(e) => {
                    setCoordsDraft(e.target.value);
                  }}
                  className={`${INPUT_CLASS} max-w-xs`}
                />
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  disabled={disabled}
                  aria-label={t('sarneg.sardot.setTyped')}
                  onClick={() => {
                    const parts = coordsDraft
                      .split(/[, ]+/)
                      .map((p) => p.trim())
                      .filter(Boolean);
                    const lat = Number(parts[0]);
                    const lon = Number(parts[1]);
                    if (!isValidSarnegLatLon(lat, lon)) {
                      addToast(t('sarneg.sardot.invalidCoords'), 'warning');
                      return;
                    }
                    void setSardotOrigin({ lat, lon })
                      .then((saved) => {
                        if (saved && !saved.persistent) {
                          addToast(t('sarneg.share.importSessionOnly'), 'warning');
                          return;
                        }
                        addToast(t('sarneg.sardot.setOk'), 'success');
                      })
                      .catch((err: unknown) => {
                        console.debug(
                          '[SarnegSettingsSection] setSardotOrigin catch: ' +
                            errLikeToLogString(err),
                        );
                        addToast(t('sarneg.storageFailed'), 'error');
                      });
                  }}
                >
                  {t('sarneg.sardot.setTyped')}
                </button>
              </div>
            </div>
          </div>
        </details>
        <details className="group border-ink-700/60 bg-ink-950/40 rounded-lg border">
          <summary className="text-ink-200 flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
            <span>{t('sarneg.share.title')}</span>
            <DetailsChevron className="text-muted h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-ink-700/60 space-y-2 border-t px-3 py-2">
            <div data-setting-anchor="app.sarneg.share" className="space-y-2">
              <p className="text-muted text-xs">{t('sarneg.share.hint')}</p>
              {shareText && !isLicensed && revealed ? (
                <div className="flex flex-wrap items-start gap-3">
                  <QrCodeImage value={shareText} size={140} ariaLabel={t('sarneg.share.qrAria')} />
                  <button
                    type="button"
                    className={buttonClassName('secondary', 'sm')}
                    aria-label={t('sarneg.share.copy')}
                    onClick={() => {
                      const copied = shareText;
                      void writeClipboardText(copied)
                        .then(() => {
                          cancelSarnegShareClipboardTimer();
                          const epoch = ++sarnegShareClipboardEpoch;
                          sarnegShareClipboardText = copied;
                          addToast(t('sarneg.share.copied'), 'success');
                          sarnegShareClipboardTimer = window.setTimeout(() => {
                            if (epoch !== sarnegShareClipboardEpoch) return;
                            void clearSarnegShareClipboardIfMatch();
                          }, 60_000);
                        })
                        .catch((err: unknown) => {
                          console.debug(
                            '[SarnegSettingsSection] share copy catch: ' + errLikeToLogString(err),
                          );
                        });
                    }}
                  >
                    {t('sarneg.share.copy')}
                  </button>
                </div>
              ) : null}
              <label htmlFor={`${idBase}-share`} className="text-ink-300 text-sm">
                {t('sarneg.share.paste')}
              </label>
              <textarea
                id={`${idBase}-share`}
                disabled={disabled}
                value={sharePaste}
                aria-label={t('sarneg.share.paste')}
                onChange={(e) => {
                  setSharePaste(e.target.value);
                }}
                className={`${INPUT_CLASS} min-h-16 w-full`}
              />
              <button
                type="button"
                className={buttonClassName('secondary', 'sm')}
                disabled={disabled || sharePaste.trim() === ''}
                aria-label={t('sarneg.share.import')}
                onClick={() => {
                  const run = (replaceConfirmed: boolean) =>
                    importShare(sharePaste, { replaceConfirmed })
                      .then((res) => {
                        if (!res.ok) {
                          if (res.needsConfirm && !replaceConfirmed) {
                            if (!window.confirm(t('sarneg.share.replaceConfirm'))) return;
                            void run(true);
                            return;
                          }
                          addToast(t('sarneg.share.importFailed'), 'error');
                          return;
                        }
                        setSharePaste('');
                        if (!res.persistent) {
                          addToast(t('sarneg.share.importSessionOnly'), 'warning');
                        } else {
                          addToast(t('sarneg.share.importOk'), 'success');
                        }
                      })
                      .catch((err: unknown) => {
                        console.debug(
                          '[SarnegSettingsSection] importShare catch: ' + errLikeToLogString(err),
                        );
                        addToast(t('sarneg.share.importFailed'), 'error');
                      });
                  void run(false);
                }}
              >
                {t('sarneg.share.import')}
              </button>
            </div>
          </div>
        </details>
        <div data-setting-anchor="app.sarneg.forget">
          <button
            type="button"
            className={buttonClassName('danger', 'sm')}
            aria-label={t('sarneg.forget')}
            onClick={() => {
              if (!window.confirm(t('sarneg.forgetConfirm'))) return;
              cancelSarnegShareClipboardTimer();
              void clearSarnegShareClipboardIfMatch();
              void forgetAll()
                .then(() => {
                  setBurnDraft('');
                  setDayNumberDraft('');
                  setDayLetterDraft('');
                  setChallengeDraft('');
                  setOfferedLetter('');
                  setSharePaste('');
                  setWordDraft('');
                  setDatedWord('');
                  setDatedDate('');
                  dayNumberTouchedRef.current = false;
                  dayLetterTouchedRef.current = false;
                  burnTouchedRef.current = false;
                  addToast(t('sarneg.forgetDone'), 'info');
                })
                .catch((err: unknown) => {
                  console.debug(
                    '[SarnegSettingsSection] forgetAll catch: ' + errLikeToLogString(err),
                  );
                  addToast(t('sarneg.forgetFailed'), 'error');
                });
            }}
          >
            {t('sarneg.forget')}
          </button>
        </div>
      </div>
    </details>
  );
}
