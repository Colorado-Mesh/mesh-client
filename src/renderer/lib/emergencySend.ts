import type { OutboxEntry, OutboxEntryInput } from '@/shared/electron-api.types';
import { isMeshProtocol } from '@/shared/meshProtocol';

import { CHAT_SEND_ERROR_DEST_KEY_KEY } from './chatSendErrorI18n';
import { errLikeToLogString } from './errLikeToLogString';
import { isFiniteUint32NodeId } from './mecp/incidentAck';
import { withMeshtasticTextSendPacing } from './meshtasticTextSendPacing';
import { getRadioCapabilities } from './radio/providerFactory';
import {
  assertReticulumSendAcked,
  resolveReticulumIdentityId,
  RETICULUM_RECEIPT_TIMEOUT_MS,
} from './reticulumOutboundReceipt';

export interface EmergencySendDeps {
  isSendAvailable: boolean;
  sendFn: (
    text: string,
    channel: number,
    destination?: number,
    replyId?: number,
  ) => Promise<string | null | undefined> | string | null | undefined;
  queueOutbox: (entry: OutboxEntryInput) => Promise<OutboxEntry>;
  protocol: string;
  viewKey: string;
  channel: number;
  toNode: number | null;
  replyId?: number | null;
  /** Test override for the Reticulum remote-receipt wait. */
  reticulumReceiptTimeoutMs?: number;
}

export type EmergencySendOutcome = 'sent' | 'queued';

function requiresDmNodeDestination(protocol: string): boolean {
  return isMeshProtocol(protocol) && getRadioCapabilities(protocol).hasReticulumInterfaceConfig;
}

function assertValidOutboxDestination(deps: Pick<EmergencySendDeps, 'protocol' | 'toNode'>): void {
  if (requiresDmNodeDestination(deps.protocol) && !isFiniteUint32NodeId(deps.toNode)) {
    throw new Error('chatPanel.selectDmFirst');
  }
}

class PermanentOutboxBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentOutboxBlockError';
  }
}

async function enqueueOutboxText(
  text: string,
  deps: EmergencySendDeps,
  priority: 'normal' | 'emergency',
): Promise<EmergencySendOutcome> {
  assertValidOutboxDestination(deps);
  await deps.queueOutbox({
    protocol: deps.protocol,
    viewKey: deps.viewKey,
    channel: deps.channel,
    toNode: deps.toNode,
    payload: text,
    replyId: deps.replyId ?? null,
    status: 'queued',
    error: null,
    nextRetryAt: null,
    groupId: null,
    groupIndex: null,
    groupTotal: null,
    priority,
  });
  return 'queued';
}

/**
 * Queue an emergency (MECP) text on the durable emergency-priority outbox. The drain sends it
 * right away when the radio is up and only removes the row once the network acknowledges it
 * (`awaitNetworkAck`), retrying indefinitely until then; the row stays visible so the operator
 * can stop retries. `queueOutbox` must trigger a drain (`useChatOutbox.queue` does; other
 * callers use `requestChatOutboxDrain`).
 * Failure point: `queueOutbox` rejecting — propagated so the caller can surface it (the message
 * is neither sent nor persisted).
 */
export function sendEmergencyText(
  text: string,
  deps: EmergencySendDeps,
): Promise<EmergencySendOutcome> {
  return enqueueOutboxText(text, deps, 'emergency');
}

/**
 * Live send with enqueue-on-failure (radio unavailable, send throws, or no Reticulum receipt).
 * Incident ACK uses `'normal'` so it does not compete with emergency reports.
 */
export async function sendTextWithOutboxFallback(
  text: string,
  deps: EmergencySendDeps,
  priority: 'normal' | 'emergency',
): Promise<EmergencySendOutcome> {
  assertValidOutboxDestination(deps);
  const replyId = deps.replyId ?? null;
  const enqueue = (): Promise<EmergencySendOutcome> => enqueueOutboxText(text, deps, priority);

  if (!deps.isSendAvailable) return enqueue();

  const send = () =>
    Promise.resolve(
      deps.sendFn(text, deps.channel, deps.toNode ?? undefined, replyId ?? undefined),
    );
  try {
    if (deps.protocol === 'meshtastic') {
      await withMeshtasticTextSendPacing(send);
    } else if (deps.protocol === 'reticulum') {
      // LXMF send returns a pending store id; only a remote receipt counts as delivered.
      const identityId = resolveReticulumIdentityId();
      const sendResult = await send();
      if (sendResult === null) {
        // Explicit null = permanent no-peer / missing LXMF delivery; do not enqueue retries.
        throw new PermanentOutboxBlockError(CHAT_SEND_ERROR_DEST_KEY_KEY);
      }
      await assertReticulumSendAcked(
        identityId,
        sendResult,
        deps.reticulumReceiptTimeoutMs ?? RETICULUM_RECEIPT_TIMEOUT_MS,
      );
    } else {
      await send();
    }
    return 'sent';
  } catch (err: unknown) {
    if (err instanceof PermanentOutboxBlockError) throw err;
    console.warn(
      `mcL0832 [emergencySend] live send failed; queueing ${priority} outbox row: ` +
        errLikeToLogString(err),
    );
    return enqueue();
  }
}
