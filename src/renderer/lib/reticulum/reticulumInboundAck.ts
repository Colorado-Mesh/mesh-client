import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { MS_PER_MINUTE, MS_PER_SECOND } from '@/shared/timeConstants';

/**
 * Confirms inbound LXMF to the sidecar once the app has handled it (stored, or dropped on
 * purpose), so `local-prop` mail the sidecar holds for the app can leave its local store
 * (`POST /api/v1/lxmf/inbound-ack`). Hashes are batched and kept until the sidecar answers ok:
 * a confirmation that never arrives only means the sidecar keeps the message and sends it again
 * after it restarts, and the app treats a repeated message hash as the same message.
 */
const INBOUND_ACK_PATH = '/api/v1/lxmf/inbound-ack';
/** Most hashes per request (the sidecar refuses more). */
export const INBOUND_ACK_BATCH_MAX = 256;
/** Most hashes held while the sidecar is unreachable; the oldest are dropped first. */
export const INBOUND_ACK_QUEUE_MAX = 4096;
const INBOUND_ACK_DEBOUNCE_MS = MS_PER_SECOND / 2;
const INBOUND_ACK_RETRY_MIN_MS = 5 * MS_PER_SECOND;
const INBOUND_ACK_RETRY_MAX_MS = MS_PER_MINUTE;
/** Sidecar answers that will not change on a retry: drop the batch. */
const INBOUND_ACK_PERMANENT_ERRORS = new Set(['INVALID_MESSAGE_HASH', 'TOO_MANY_MESSAGE_HASHES']);
const MESSAGE_HASH_PATTERN = /^[0-9a-f]{64}$/;

const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;
let retryDelayMs = INBOUND_ACK_RETRY_MIN_MS;

/** Queue the `message_hash` of an inbound message the app has handled. */
export function queueReticulumInboundAck(messageHash: string): void {
  const hash = messageHash.trim().toLowerCase();
  if (!MESSAGE_HASH_PATTERN.test(hash)) return;
  pending.delete(hash);
  pending.add(hash);
  while (pending.size > INBOUND_ACK_QUEUE_MAX) {
    const oldest = pending.values().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
  schedule(INBOUND_ACK_DEBOUNCE_MS);
}

function schedule(delayMs: number): void {
  if (timer !== null || sending) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, delayMs);
}

function sidecarError(result: unknown): string | null {
  if (result == null || typeof result !== 'object') return 'unexpected answer';
  const record = result as Record<string, unknown>;
  if (record.ok === true) return null;
  return typeof record.error === 'string' ? record.error : 'unexpected answer';
}

async function flush(): Promise<void> {
  if (sending || pending.size === 0) return;
  sending = true;
  const batch = [...pending].slice(0, INBOUND_ACK_BATCH_MAX);
  let error: string | null;
  try {
    const result: unknown = await window.electronAPI.reticulum.proxyPost(INBOUND_ACK_PATH, {
      message_hashes: batch,
    });
    error = sidecarError(result);
  } catch (e) {
    // Kept for a retry below; the proxy throws on a rate limit or a stopped sidecar.
    console.debug('[reticulumInboundAck] confirmation request failed: ' + errLikeToLogString(e));
    error = e instanceof Error ? e.message : String(e);
  }
  sending = false;
  if (error === null || INBOUND_ACK_PERMANENT_ERRORS.has(error)) {
    if (error !== null) {
      console.debug('[reticulumInboundAck] sidecar refused a confirmation batch: ' + error);
    }
    for (const hash of batch) pending.delete(hash);
    retryDelayMs = INBOUND_ACK_RETRY_MIN_MS;
    if (pending.size > 0) schedule(0);
    return;
  }
  console.debug('[reticulumInboundAck] confirmation not delivered, will retry: ' + error);
  schedule(retryDelayMs);
  retryDelayMs = Math.min(retryDelayMs * 2, INBOUND_ACK_RETRY_MAX_MS);
}

/** Test hook: how many confirmed hashes wait to be sent. */
export function pendingReticulumInboundAckCountForTest(): number {
  return pending.size;
}

/** Test hook: forget every queued hash and timer. */
export function resetReticulumInboundAckForTest(): void {
  pending.clear();
  if (timer !== null) clearTimeout(timer);
  timer = null;
  sending = false;
  retryDelayMs = INBOUND_ACK_RETRY_MIN_MS;
}
