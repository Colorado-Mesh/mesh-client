/**
 * Connect-time MeshCore channel snapshot.
 *
 * `meshcore.js` `getChannels()` reads index 0, 1, 2… until the companion answers `Err`, then
 * resolves with whatever it has. Its `Err` listener is connection-wide, so **any** error from a
 * concurrent companion RPC truncates the list — often to just Public (slot 0) even though the
 * radio has more channels. Prefer the indexed {@link readRadioChannels} path (device-query
 * capacity + GET_CHANNEL), which does not share that truncator. If that indexed path fails
 * (pre-v3 firmware, or a dropped/timed-out indexed reply), fall back to the SDK scan so a
 * connect can still populate channel tabs.
 *
 * Pre-v3 firmware never reports table capacity, and `getChannels()` stops on any `Err`, so a
 * short SDK list cannot prove the table ended. Those dumps stay incomplete and must not prune
 * saved Chat slots. A full 40-slot SDK scan is complete. v3+ indexed timeouts retry once
 * before the SDK fallback.
 */

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import type { MeshCoreChannelRaw } from './meshcore/meshcoreHookTypes';
import {
  type ChannelReadConnection,
  readRadioChannels,
  runRadioChatOperation,
} from './meshcore/meshcoreRadioChatSync';
import { MESHCORE_CHANNEL_INDEX_MAX } from './meshcoreUtils';

const MESHCORE_CHANNEL_READ_ATTEMPTS = 3;
const MESHCORE_CHANNEL_RETRY_DELAY_MS = 400;

export interface ReadMeshcoreChannelsOptions {
  /** Setup-generation guard; checked between attempts and before each re-read. */
  isCancelled?: () => boolean;
  attempts?: number;
  delayMs?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function readMeshcoreChannelsWithRetry<T>(
  readOnce: () => Promise<readonly T[]>,
  options: ReadMeshcoreChannelsOptions = {},
): Promise<readonly T[]> {
  const attempts = Math.max(1, options.attempts ?? MESHCORE_CHANNEL_READ_ATTEMPTS);
  const delayMs = Math.max(0, options.delayMs ?? MESHCORE_CHANNEL_RETRY_DELAY_MS);
  const isCancelled = options.isCancelled ?? (() => false);

  let channels = await readOnce();
  for (let attempt = 1; attempt < attempts && channels.length === 0; attempt++) {
    if (isCancelled()) return channels;
    if (delayMs > 0) await delay(delayMs);
    if (isCancelled()) return channels;
    channels = await readOnce();
  }
  return channels;
}

export interface MeshcoreInitChannelConnection extends ChannelReadConnection {
  getChannels: () => Promise<MeshCoreChannelRaw[]>;
}

/**
 * Connect-time channel dump: indexed companion reads first, SDK scan when indexed reads fail.
 * Callers must not overlap this with other companion RPCs on the same link.
 */
export interface MeshcoreInitChannelDump {
  channels: readonly MeshCoreChannelRaw[];
  /**
   * Indexed capacity reads are complete, including empty slots. The SDK scan stops
   * on any companion error, so a short list is not a finished table. A scan that
   * returns every slot through {@link MESHCORE_CHANNEL_INDEX_MAX} is complete.
   */
  complete: boolean;
  /**
   * Channel send may proceed. Complete dumps are send-ready. Pre-v3 firmware
   * cannot prove a finished table, so a non-empty SDK scan is also send-ready
   * while `complete` stays false and omitted saved slots are not pruned.
   */
  sendReady: boolean;
}

function sdkScanCoversFullTable(channels: readonly MeshCoreChannelRaw[]): boolean {
  if (channels.length !== MESHCORE_CHANNEL_INDEX_MAX + 1) return false;
  const seen = new Set<number>();
  for (const channel of channels) {
    if (!Number.isInteger(channel.channelIdx)) return false;
    seen.add(channel.channelIdx);
  }
  for (let index = 0; index <= MESHCORE_CHANNEL_INDEX_MAX; index++) {
    if (!seen.has(index)) return false;
  }
  return true;
}

function isMissingChannelCapacityError(error: unknown): boolean {
  return (
    error instanceof Error && error.message === 'Radio did not report a supported channel capacity'
  );
}

export async function fetchMeshcoreInitChannels(
  conn: MeshcoreInitChannelConnection,
  options: ReadMeshcoreChannelsOptions & {
    assertCurrent?: () => void;
    /** Optional timeout wrapper around the SDK `getChannels` path only. */
    sdkRead?: () => Promise<readonly MeshCoreChannelRaw[]>;
  } = {},
): Promise<MeshcoreInitChannelDump> {
  const assertCurrent = options.assertCurrent ?? (() => undefined);
  const isCancelled = options.isCancelled ?? (() => false);
  const sdkRead = options.sdkRead ?? (() => conn.getChannels());

  assertCurrent();
  if (isCancelled()) return { channels: [], complete: false, sendReady: false };

  const readIndexed = () =>
    runRadioChatOperation(conn, () => readRadioChannels(conn, assertCurrent));

  let missingCapacity: boolean;
  try {
    const channels = await readIndexed();
    return { channels, complete: true, sendReady: true };
  } catch (e: unknown) {
    missingCapacity = isMissingChannelCapacityError(e);
    console.debug(
      '[renderer/lib/meshcoreChannelFetch] indexed channel read failed: ' + errLikeToLogString(e),
    );
    if (!missingCapacity && !isCancelled()) {
      try {
        const channels = await readIndexed();
        return { channels, complete: true, sendReady: true };
      } catch (retryError: unknown) {
        missingCapacity = isMissingChannelCapacityError(retryError);
        console.debug(
          '[renderer/lib/meshcoreChannelFetch] indexed channel retry failed; falling back to SDK scan: ' +
            errLikeToLogString(retryError),
        );
      }
    } else {
      console.debug(
        '[renderer/lib/meshcoreChannelFetch] falling back to SDK scan: ' + errLikeToLogString(e),
      );
    }
  }

  if (isCancelled()) return { channels: [], complete: false, sendReady: false };
  const channels = await readMeshcoreChannelsWithRetry(() => sdkRead(), {
    isCancelled,
    attempts: options.attempts,
    delayMs: options.delayMs,
  });
  const complete = sdkScanCoversFullTable(channels);
  return {
    channels,
    complete,
    sendReady: complete || (missingCapacity && channels.length > 0),
  };
}
