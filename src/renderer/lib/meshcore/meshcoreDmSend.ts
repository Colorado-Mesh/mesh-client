/**
 * MeshCore DM send helpers: Err-code normalization for meshcore.js bare reject(),
 * and async pubkey resolve (session/registry/store/SQLite/radio contacts).
 */
import type { Connection } from '@liamcottle/meshcore.js';

import { resolveMeshcoreNodePubKey } from '../../hooks/meshcore/meshcoreHookPreamble';
import type { NodeRecord } from '../../stores/nodeStore';
import {
  isMeshcoreNotFoundError,
  MESHCORE_RADIO_ERR_NOT_FOUND,
  MeshcoreRadioRejectedError,
} from '../meshcoreRadioErr';
import { pubkeyToNodeId } from '../meshcoreUtils';
import { tryGetMeshcoreSession } from '../sessions/meshcoreSession';
import { MS_PER_SECOND } from '../timeConstants';
import type { IdentityId } from '../types';
import { registerMeshcorePubKey } from './meshcorePubKeyRegistry';

const RESPONSE_CODE_OK = 0; // meshcore.js Constants.ResponseCodes.Ok
const RESPONSE_CODE_ERR = 1; // meshcore.js Constants.ResponseCodes.Err
const RESPONSE_CODE_SENT = 6; // meshcore.js Constants.ResponseCodes.Sent
const TXT_TYPE_PLAIN = 0; // meshcore.js Constants.TxtTypes.Plain

interface MeshcoreTimestampCommandConnection {
  sendCommandSendTxtMsg(
    txtType: number,
    attempt: number,
    senderTimestamp: number,
    pubKeyPrefix: Uint8Array,
    text: string,
  ): Promise<void>;
  sendCommandSendChannelTxtMsg(
    txtType: number,
    channelIdx: number,
    senderTimestamp: number,
    text: string,
  ): Promise<void>;
}

interface MeshcoreSendResponse {
  expectedAckCrc?: number;
  estTimeout?: number;
}

/** Wire sender timestamp in Unix seconds, or the SDK's own `Date.now()` when not supplied. */
function wireTimestampSec(timestampSec: number | undefined): number {
  return timestampSec != null && Number.isSafeInteger(timestampSec) && timestampSec > 0
    ? timestampSec
    : Math.floor(Date.now() / 1000);
}

/**
 * SendTxtMsg with our stored timestamp. The SDK's `sendTextMessage()` always stamps
 * `Date.now()`, which breaks reaction hashes and resend deduplication after a reconnect wait.
 */
function sendTextFrameWithTimestamp(
  conn: Connection,
  destinationPubKey: Uint8Array,
  text: string,
  timestampSec: number,
): Promise<MeshcoreSendResponse> {
  const command = conn as Connection & MeshcoreTimestampCommandConnection;
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      conn.off(RESPONSE_CODE_SENT, onSent);
      conn.off(RESPONSE_CODE_ERR, onErr);
    };
    const onSent = (...args: unknown[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve((args[0] as MeshcoreSendResponse | undefined) ?? {});
    };
    const onErr = (...args: unknown[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- preserve SDK Err payload
      reject(args[0]);
    };
    conn.once(RESPONSE_CODE_SENT, onSent);
    conn.once(RESPONSE_CODE_ERR, onErr);
    command
      .sendCommandSendTxtMsg(TXT_TYPE_PLAIN, 0, timestampSec, destinationPubKey, text)
      .catch((e: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- preserve SDK Err payload
        reject(e);
      });
  });
}

/** SendChannelTxtMsg with our stored timestamp; mirrors the SDK's Ok/Err wait. */
export async function meshcoreSendChannelTextMessageWithTimestamp(
  conn: Connection,
  channelIndex: number,
  text: string,
  timestampSec?: number,
): Promise<void> {
  const command = conn as Connection & MeshcoreTimestampCommandConnection;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      conn.off(RESPONSE_CODE_OK, onOk);
      conn.off(RESPONSE_CODE_ERR, onErr);
    };
    const onOk = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onErr = (...args: unknown[]): void => {
      if (settled) return;
      settled = true;
      cleanup();
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- preserve SDK Err payload
      reject(args[0]);
    };
    conn.once(RESPONSE_CODE_OK, onOk);
    conn.once(RESPONSE_CODE_ERR, onErr);
    command
      .sendCommandSendChannelTxtMsg(
        TXT_TYPE_PLAIN,
        channelIndex,
        wireTimestampSec(timestampSec),
        text,
      )
      .catch((e: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- preserve SDK Err payload
        reject(e);
      });
  });
}

/** Bound wait so a hung send cannot block later calls on the same connection forever. */
const MESHCORE_SEND_ERR_CODE_QUEUE_WAIT_MS = 45 * MS_PER_SECOND;

/** Thrown when a prior send is still in flight after the queue wait bound. */
export const MESHCORE_SEND_PRIOR_IN_FLIGHT =
  'MeshCore send blocked: prior send still in flight on this connection';

const sendErrCodeQueues = new WeakMap<object, Promise<unknown>>();

export interface ResolveMeshcoreDmDestinationPubKeyAsyncOpts {
  /** Live companion — used to scan getContacts when SQLite/maps miss the key. */
  conn?: Connection | null;
}

export async function resolveMeshcoreDmDestinationPubKeyAsync(
  _identityId: IdentityId,
  nodeId: number,
  storeRecord: NodeRecord | undefined,
  opts: ResolveMeshcoreDmDestinationPubKeyAsyncOpts = {},
): Promise<Uint8Array | undefined> {
  const sessionKey = tryGetMeshcoreSession()?.getDestinationPubKey?.(nodeId);
  const map = new Map<number, Uint8Array>();
  if (sessionKey) map.set(nodeId, sessionKey);
  const resolved = await resolveMeshcoreNodePubKey(nodeId, map, storeRecord?.publicKey);
  if (resolved) {
    registerMeshcorePubKey(nodeId, resolved);
    return resolved;
  }

  const conn = opts.conn;
  if (!conn || typeof conn.getContacts !== 'function') return undefined;

  try {
    const contacts = await conn.getContacts();
    const match = Array.isArray(contacts)
      ? contacts.find((c) => {
          const pk = (c as { publicKey?: Uint8Array }).publicKey;
          return pk instanceof Uint8Array && pk.byteLength === 32 && pubkeyToNodeId(pk) === nodeId;
        })
      : undefined;
    const radioKey = (match as { publicKey?: Uint8Array } | undefined)?.publicKey;
    if (radioKey instanceof Uint8Array && radioKey.byteLength === 32) {
      registerMeshcorePubKey(nodeId, radioKey);
      return radioKey;
    }
  } catch (e: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreDmSend] catch:', e);
  }
  return undefined;
}

async function runExclusivePerConnection<T>(conn: object, work: () => Promise<T>): Promise<T> {
  const prev = sendErrCodeQueues.get(conn) ?? Promise.resolve();
  let priorSettled = false;
  let queueWaitTimedOut = false;
  const prevTracked = prev.finally(() => {
    priorSettled = true;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = prevTracked
    .catch((e: unknown) => {
      console.debug('[renderer/lib/meshcore/meshcoreDmSend] catch:', e);
    })
    .then(() => gate);
  sendErrCodeQueues.set(conn, queued);

  await Promise.race([
    prevTracked,
    new Promise<void>((resolve) => {
      setTimeout(() => {
        queueWaitTimedOut = true;
        resolve();
      }, MESHCORE_SEND_ERR_CODE_QUEUE_WAIT_MS);
    }),
  ]);

  // Queue depth is runtime-dependent; the linter cannot see concurrent sends on one conn.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- prior may outlive the wait bound
  if (queueWaitTimedOut && !priorSettled) {
    // Skipped send: open this gate only after the prior send's queue slot settles so C cannot bypass A.
    void prevTracked.finally(() => {
      release();
    });
    throw new Error(MESHCORE_SEND_PRIOR_IN_FLIGHT);
  }

  try {
    return await work();
  } finally {
    release();
    if (sendErrCodeQueues.get(conn) === queued) {
      sendErrCodeQueues.delete(conn);
    }
  }
}

/**
 * Call companion sendTextMessage, mapping bare reject() + Err payload to MeshcoreRadioRejectedError.
 * Serialized per connection so an Err event can only attach to the active send.
 */
export async function meshcoreSendTextMessageWithErrCode(
  conn: Connection,
  destinationPubKey: Uint8Array,
  text: string,
  timestampSec?: number,
): Promise<{ expectedAckCrc?: number; estTimeout?: number }> {
  return runExclusivePerConnection(conn, async () => {
    let errCodeFromEvent: number | undefined;
    const onErr = (response: { errCode?: number } | undefined): void => {
      if (response && typeof response.errCode === 'number') {
        errCodeFromEvent = response.errCode;
      }
    };
    conn.once(RESPONSE_CODE_ERR, onErr as (...args: unknown[]) => void);
    try {
      return await sendTextFrameWithTimestamp(
        conn,
        destinationPubKey,
        text,
        wireTimestampSec(timestampSec),
      );
    } catch (e: unknown) {
      if (e === undefined || e === null) {
        throw new MeshcoreRadioRejectedError(
          'MeshCore sendTextMessage rejected',
          errCodeFromEvent ?? MESHCORE_RADIO_ERR_NOT_FOUND,
        );
      }
      if (typeof e === 'object' && 'errCode' in e && typeof e.errCode === 'number') {
        throw new MeshcoreRadioRejectedError('MeshCore sendTextMessage rejected', e.errCode);
      }
      throw e;
    } finally {
      try {
        conn.off(RESPONSE_CODE_ERR, onErr as (...args: unknown[]) => void);
      } catch (e: unknown) {
        console.debug('[renderer/lib/meshcore/meshcoreDmSend] catch:', e);
      }
    }
  });
}

/** Companion SendTxtMsg with one NOT_FOUND contact restore retry (matches `sendChatOnIdentity`). */
export async function meshcoreSendTextMessageWithNotFoundRestore(
  conn: Connection,
  destinationPubKey: Uint8Array,
  text: string,
  restoreContact: () => Promise<void>,
  timestampSec?: number,
): Promise<{ expectedAckCrc?: number; estTimeout?: number }> {
  try {
    return await meshcoreSendTextMessageWithErrCode(conn, destinationPubKey, text, timestampSec);
  } catch (e: unknown) {
    if (!isMeshcoreNotFoundError(e)) {
      throw e;
    }
    await restoreContact();
    return await meshcoreSendTextMessageWithErrCode(conn, destinationPubKey, text, timestampSec);
  }
}
