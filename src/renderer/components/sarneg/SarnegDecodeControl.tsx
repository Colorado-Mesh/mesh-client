import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SarnegDecodedMapButton } from '@/renderer/components/sarneg/SarnegDecodedMapButton';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  clampSarnegTimestampMs,
  decodeSarneg,
  hasSarnegMarker,
  looksLikeUnmarkedSarneg,
  resolveWordForTimestamp,
  stripMultipartPrefix,
} from '@/renderer/lib/sarneg/codec';
import { useSarnegStore } from '@/renderer/stores/sarnegStore';

const HIDE_MS = 60_000;

export interface SarnegDecodeControlProps {
  payload: string;
  messageTimestampMs: number;
  onOpenSettings?: () => void;
  /** Per-chat license guard — do not read the shared store (multi-protocol race). */
  licensedBlocked?: boolean;
  /** Incident Command: expand decoded text automatically instead of tap-to-decode. */
  autoDecode?: boolean;
}

export interface SarnegDecodeVisibility {
  show: boolean;
  /** Untagged heuristic match rather than the explicit `[SARNEG]` marker. */
  maybe: boolean;
  /** Marker present but no code word is available for the message's UTC date. */
  missingWord: boolean;
}

export function shouldShowSarnegDecode(
  payload: string,
  word: string | null,
  decodeUnmarked: boolean,
): SarnegDecodeVisibility {
  // Multi-part chunks carry a leading `[n/m] `; strip it so the marker/heuristic still
  // see the coded body, while mid-sentence `[SARNEG]` mentions stay unflagged.
  const body = stripMultipartPrefix(payload);
  if (hasSarnegMarker(body)) {
    return { show: true, maybe: false, missingWord: word == null };
  }
  if (decodeUnmarked && word && looksLikeUnmarkedSarneg(body, word)) {
    return { show: true, maybe: true, missingWord: false };
  }
  return { show: false, maybe: false, missingWord: false };
}

export function SarnegDecodeControl({
  payload,
  messageTimestampMs,
  onOpenSettings,
  licensedBlocked = false,
  autoDecode = false,
}: SarnegDecodeControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [decoded, setDecoded] = useState<string | null>(null);
  const [autoDecodeDismissed, setAutoDecodeDismissed] = useState(false);
  const sardotOrigin = useSarnegStore((s) => s.sardotOrigin);
  const primaryWord = useSarnegStore((s) => s.primaryWord);
  const datedWords = useSarnegStore((s) => s.datedWords);
  const decodeUnmarked = useSarnegStore((s) => s.decodeUnmarked);
  const word = useMemo(
    () =>
      resolveWordForTimestamp(primaryWord, datedWords, clampSarnegTimestampMs(messageTimestampMs)),
    [primaryWord, datedWords, messageTimestampMs],
  );
  const visibility = useMemo(
    () => shouldShowSarnegDecode(payload, word, decodeUnmarked),
    [payload, word, decodeUnmarked],
  );

  useEffect(() => {
    if (!autoDecode || autoDecodeDismissed || !visibility.show || word == null || decoded != null)
      return;
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-decode into local display state
      setDecoded(decodeSarneg(payload, word));

      setOpen(true);
    } catch (e: unknown) {
      console.debug('[SarnegDecodeControl] auto-decode catch: ' + errLikeToLogString(e));
    }
  }, [autoDecode, autoDecodeDismissed, decoded, payload, visibility.show, word]);

  useEffect(() => {
    // Incident Command auto-decode stays visible until the operator hides it.
    if (!open || autoDecode) return;
    const id = window.setTimeout(() => {
      setOpen(false);
      setDecoded(null);
    }, HIDE_MS);
    return () => {
      window.clearTimeout(id);
    };
  }, [open, decoded, autoDecode]);

  if (licensedBlocked || !visibility.show) return null;

  if (visibility.missingWord) {
    return (
      <div className="mt-1 flex flex-col gap-0.5">
        <button
          type="button"
          className="text-2xs text-left text-cyan-300/90 underline-offset-2 hover:underline"
          aria-label={t('chatPanel.sarnegMissingWord')}
          onClick={() => {
            onOpenSettings?.();
          }}
        >
          <span className="text-bright-green mr-1 font-semibold">
            {t('chatPanel.sarnegDecodedBadge')}
          </span>
          {t('chatPanel.sarnegMissingWord')}
        </button>
      </div>
    );
  }

  return (
    <div className="mt-1 flex flex-col gap-0.5">
      <button
        type="button"
        className="text-2xs text-left text-cyan-300/90 underline-offset-2 hover:underline"
        aria-label={
          open
            ? t('chatPanel.sarnegHideDecode')
            : visibility.maybe
              ? t('chatPanel.sarnegMaybe')
              : t('chatPanel.sarnegTapToDecode')
        }
        onClick={() => {
          if (open) {
            setOpen(false);
            setDecoded(null);
            if (autoDecode) setAutoDecodeDismissed(true);
            return;
          }
          if (!word) {
            onOpenSettings?.();
            return;
          }
          void useSarnegStore
            .getState()
            .refreshSarnegUtcDay()
            .then(() => {
              const state = useSarnegStore.getState();
              const fresh = resolveWordForTimestamp(
                state.primaryWord,
                state.datedWords,
                clampSarnegTimestampMs(messageTimestampMs),
              );
              if (!fresh) {
                onOpenSettings?.();
                return;
              }
              try {
                setDecoded(decodeSarneg(payload, fresh));
                setOpen(true);
              } catch (e: unknown) {
                console.debug('[SarnegDecodeControl] decode catch: ' + errLikeToLogString(e));
                onOpenSettings?.();
              }
            });
        }}
      >
        {open
          ? t('chatPanel.sarnegHideDecode')
          : visibility.maybe
            ? t('chatPanel.sarnegMaybe')
            : t('chatPanel.sarnegTapToDecode')}
      </button>
      {open && decoded != null ? (
        <>
          <p className="text-2xs text-ink-100 whitespace-pre-wrap">
            <span className="text-bright-green mr-1 font-semibold">
              {t('chatPanel.sarnegDecodedBadge')}
            </span>
            <span>{decoded}</span>
          </p>
          <SarnegDecodedMapButton decodedText={decoded} sardotOrigin={sardotOrigin} />
        </>
      ) : null}
    </div>
  );
}
