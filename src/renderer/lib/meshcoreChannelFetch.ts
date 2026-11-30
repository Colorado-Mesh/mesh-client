/**
 * Connect-time MeshCore channel snapshot.
 *
 * `meshcore.js` `getChannels()` reads index 0, 1, 2… until the companion answers `Err`, then
 * resolves with whatever it has. Its `Err` listener is connection-wide, so **any** error from a
 * concurrent companion RPC (self-info, contacts, an unsupported command) truncates the list to
 * zero even though the radio has channels. An empty channel table is never legitimate: firmware
 * always exposes at least channel 0 (Public), so re-read before accepting it.
 *
 * When the SDK scan stays empty, fall back to {@link readRadioChannels} (device-query capacity +
 * indexed GET_CHANNEL). That path does not share the SDK's connection-wide Err truncator.
 */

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
 * Connect-time channel dump: SDK scan with empty-retry, then indexed companion reads if still empty.
 * Callers must not overlap this with other companion RPCs (self-info / contacts) on the same link.
 */
export async function fetchMeshcoreInitChannels(
  conn: MeshcoreInitChannelConnection,
  options: ReadMeshcoreChannelsOptions & {
    assertCurrent?: () => void;
    /** Optional timeout wrapper around the SDK `getChannels` path only. */
    sdkRead?: () => Promise<readonly MeshCoreChannelRaw[]>;
  } = {},
): Promise<readonly MeshCoreChannelRaw[]> {
  const assertCurrent = options.assertCurrent ?? (() => undefined);
  const isCancelled = options.isCancelled ?? (() => false);
  const sdkRead = options.sdkRead ?? (() => conn.getChannels());

  const fromSdk = await readMeshcoreChannelsWithRetry(() => sdkRead(), {
    isCancelled,
    attempts: options.attempts,
    delayMs: options.delayMs,
  });
  if (fromSdk.length > 0 || isCancelled()) return fromSdk;

  assertCurrent();
  try {
    return await runRadioChatOperation(conn, () => readRadioChannels(conn, assertCurrent));
  } catch (e: unknown) {
    // Pre-v3 firmware has no capacity byte; indexed dump throws — keep the empty SDK result.
    if (e instanceof Error && e.message.includes('supported channel capacity')) {
      return fromSdk;
    }
    throw e;
  }
}
