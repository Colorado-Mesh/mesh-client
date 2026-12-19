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
 */

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

import type { MeshCoreChannelRaw } from './meshcore/meshcoreHookTypes';
import {
  type ChannelReadConnection,
  readRadioChannels,
  runRadioChatOperation,
} from './meshcore/meshcoreRadioChatSync';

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
 * Connect-time channel dump: indexed companion reads first, SDK scan only for pre-v3 firmware.
 * Callers must not overlap this with other companion RPCs on the same link.
 */
export interface MeshcoreInitChannelDump {
  channels: readonly MeshCoreChannelRaw[];
  /**
   * Indexed capacity reads are complete, including empty slots. The SDK scan stops
   * on any companion error, so a short list is not a finished table.
   */
  complete: boolean;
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
  if (isCancelled()) return { channels: [], complete: false };

  try {
    const channels = await runRadioChatOperation(conn, () =>
      readRadioChannels(conn, assertCurrent),
    );
    return { channels, complete: true };
  } catch (e: unknown) {
    console.debug(
      '[renderer/lib/meshcoreChannelFetch] indexed channel read failed; falling back to SDK scan: ' +
        errLikeToLogString(e),
    );
  }

  if (isCancelled()) return { channels: [], complete: false };
  const channels = await readMeshcoreChannelsWithRetry(() => sdkRead(), {
    isCancelled,
    attempts: options.attempts,
    delayMs: options.delayMs,
  });
  return { channels, complete: false };
}
