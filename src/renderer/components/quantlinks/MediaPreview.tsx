// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { logCaughtDebug } from '@/renderer/lib/caughtErrorPolicy';
import {
  formatClock,
  formatSize,
  quantlinks,
  quantlinksCall,
  quantlinksCode,
} from '@/renderer/lib/quantlinksClient';
import {
  decodedAudio,
  MAX_BUFFERED,
  mediaKind,
  openWav,
  RangeCache,
  readAll,
  WindowedPlayer,
} from '@/renderer/lib/quantlinksMedia';
import { QUANTLINKS_POSITION_TICK_MS } from '@/renderer/lib/timeConstants';

import { Action, ErrorNotice, MUTED, type OnRefused } from './common';

type Loaded =
  | { kind: 'audio'; player: WindowedPlayer; duration: number; streamed: boolean }
  | { kind: 'video'; url: string }
  | { kind: 'none' };

export function MediaPreview({
  objectId,
  mailbox,
  length,
  onRefused,
}: {
  objectId: string;
  mailbox: string;
  length: number;
  onRefused: OnRefused;
}) {
  const { t, i18n } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetched, setFetched] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);

  const fail = useEffectEvent((err: unknown) => {
    logCaughtDebug('quantlinks', err, 'media');
    const code = quantlinksCode(err);
    setError(code);
    onRefused(code);
  });

  useEffect(() => {
    let live = true;
    let handle: number | null = null;
    let cache: RangeCache | null = null;
    let player: WindowedPlayer | null = null;
    let url: string | null = null;
    const close = () => {
      if (handle !== null) void quantlinksCall('mediaClose', { handle });
      handle = null;
    };
    const load = async () => {
      const opened = await quantlinks('mediaOpen', { objectId, mailbox });
      handle = opened.handle;
      if (!live) {
        close();
        return;
      }
      const source = new RangeCache(opened.length, async (offset, size) => {
        const range = await quantlinks('mediaRead', {
          handle: opened.handle,
          offset,
          length: size,
        });
        if (live) setFetched(range.fetched);
        return range.bytes;
      });
      cache = source;
      const kind = mediaKind(opened.mediaType);
      let audio =
        kind === 'audio' && opened.mediaType.includes('wav') ? await openWav(source) : null;
      const streamed = audio !== null;
      if (!audio && (kind === null || opened.length > MAX_BUFFERED[kind])) {
        if (live) setLoaded({ kind: 'none' });
        return;
      }
      if (kind === 'video') {
        const bytes = await readAll(source, () => live);
        if (!live) return;
        url = URL.createObjectURL(new Blob([bytes], { type: opened.mediaType }));
        setLoaded({ kind, url });
        return;
      }
      if (!audio) {
        const bytes = await readAll(source, () => live);
        audio = decodedAudio(
          await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer),
        );
      }
      if (!live) return;
      const made = new WindowedPlayer(audio, (now, failure) => {
        setPlaying(now);
        setPosition(made.position);
        if (failure !== undefined) fail(failure);
      });
      player = made;
      setLoaded({ kind: 'audio', player: made, duration: audio.duration, streamed });
    };
    load().catch((err: unknown) => {
      console.debug('[quantlinks] media preview failed');
      if (live) fail(err);
    });
    return () => {
      live = false;
      player?.close();
      cache?.clear();
      if (url) URL.revokeObjectURL(url);
      close();
    };
  }, [objectId, mailbox]);

  const player = loaded?.kind === 'audio' ? loaded.player : null;
  useEffect(() => {
    if (!player || !playing) return;
    const timer = setInterval(() => {
      setPosition(player.position);
    }, QUANTLINKS_POSITION_TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [player, playing]);

  return (
    <div
      className="space-y-2"
      data-testid="quantlinks-media"
      data-fetched={fetched}
      data-position={Math.floor(position)}
    >
      <ErrorNotice code={error} />
      {!loaded && !error && <p className={MUTED}>{t('quantlinks.loading')}</p>}
      {loaded?.kind === 'none' && <p className={MUTED}>{t('quantlinks.media.unsupported')}</p>}
      {loaded?.kind === 'video' && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- user-supplied files carry no caption track
        <video controls src={loaded.url} className="max-h-80 max-w-full" />
      )}
      {loaded?.kind === 'audio' && (
        <>
          <div className="flex items-center gap-2">
            <Action
              label={playing ? t('quantlinks.media.pause') : t('quantlinks.media.play')}
              onClick={() => {
                setError(null);
                if (playing) loaded.player.pause();
                else loaded.player.play();
              }}
            />
            <input
              type="range"
              className="accent-brand-green min-w-0 flex-1"
              aria-label={t('quantlinks.media.position')}
              aria-valuetext={formatClock(position)}
              min={0}
              max={Math.ceil(loaded.duration)}
              step={1}
              value={Math.floor(position)}
              onChange={(event) => {
                loaded.player.seek(Number(event.target.value));
              }}
            />
            <span className="tabular-nums">
              {formatClock(position)} / {formatClock(loaded.duration)}
            </span>
          </div>
          <p className={MUTED}>
            {loaded.streamed ? t('quantlinks.media.streamed') : t('quantlinks.media.buffered')}
          </p>
        </>
      )}
      {fetched > 0 && (
        <p className={MUTED}>
          {t('quantlinks.media.fetched', {
            fetched: formatSize(Math.min(fetched, length), i18n.language),
            total: formatSize(length, i18n.language),
          })}
        </p>
      )}
    </div>
  );
}
