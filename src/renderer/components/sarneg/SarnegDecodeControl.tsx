import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SarnegDecodedMapButton } from '@/renderer/components/sarneg/SarnegDecodedMapButton';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  clampSarnegTimestampMs,
  decodeSarneg,
  looksLikeUnmarkedSarneg,
  resolveWordForTimestamp,
  stripSarnegTag,
} from '@/renderer/lib/sarneg/codec';
import { useSarnegStore } from '@/renderer/stores/sarnegStore';

const HIDE_MS = 60_000;

export interface SarnegDecodeControlProps {
  payload: string;
  messageTimestampMs: number;
  onOpenSettings?: () => void;
  /** Per-chat license guard — do not read the shared store (multi-protocol race). */
  licensedBlocked?: boolean;
}

export function shouldShowSarnegDecode(
  payload: string,
  word: string | null,
  decodeUnmarked: boolean,
): { show: boolean; maybe: boolean } {
  const { tagged } = stripSarnegTag(payload);
  if (tagged) return { show: true, maybe: false };
  if (decodeUnmarked && word && looksLikeUnmarkedSarneg(payload, word)) {
    return { show: true, maybe: true };
  }
  return { show: false, maybe: false };
}

export function SarnegDecodeControl({
  payload,
  messageTimestampMs,
  onOpenSettings,
  licensedBlocked = false,
}: SarnegDecodeControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [decoded, setDecoded] = useState<string | null>(null);
  const decodeUnmarked = useSarnegStore((s) => s.decodeUnmarked);
  const sardotOrigin = useSarnegStore((s) => s.sardotOrigin);
  const primaryWord = useSarnegStore((s) => s.primaryWord);
  const datedWords = useSarnegStore((s) => s.datedWords);
  const { tagged } = stripSarnegTag(payload);
  // Tagged messages do not need a word for visibility; avoid date resolution until needed.
  const needsWord = tagged || decodeUnmarked;
  const word = needsWord
    ? resolveWordForTimestamp(primaryWord, datedWords, clampSarnegTimestampMs(messageTimestampMs))
    : null;
  const visibility = shouldShowSarnegDecode(payload, word, decodeUnmarked);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      setOpen(false);
      setDecoded(null);
    }, HIDE_MS);
    return () => {
      window.clearTimeout(id);
    };
  }, [open, decoded]);

  if (licensedBlocked || !visibility.show) return null;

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
        {!word
          ? t('chatPanel.sarnegNoWord')
          : open
            ? t('chatPanel.sarnegHideDecode')
            : visibility.maybe
              ? t('chatPanel.sarnegMaybe')
              : t('chatPanel.sarnegTapToDecode')}
      </button>
      {open && decoded != null ? (
        <>
          <p className="text-2xs text-ink-100 whitespace-pre-wrap">{decoded}</p>
          <SarnegDecodedMapButton decodedText={decoded} sardotOrigin={sardotOrigin} />
        </>
      ) : null}
    </div>
  );
}
