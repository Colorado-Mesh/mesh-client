import { useEffect, useRef } from 'react';

import { getAppSettingsRaw } from '@/renderer/lib/appSettingsStorage';
import { loadMutedViews } from '@/renderer/lib/chatPanelProtocolStorage';
import { chatViewKeyForMessage } from '@/renderer/lib/chatUnreadCounts';
import i18n from '@/renderer/lib/i18n';
import { isChatMessageSenderBlocked } from '@/renderer/lib/loraBlocklist';
import { beaconCancelToNodeForMessage } from '@/renderer/lib/mecp/beaconCancel';
import { isBeacon, isBeaconCancel } from '@/renderer/lib/mecp/engine';
import { notifyMecpAlertsSuppressed, triggerMecpAlert } from '@/renderer/lib/mecp/mecpAlert';
import { recordMecpAlert } from '@/renderer/lib/mecp/mecpAlertThrottle';
import {
  getCachedMecpLanguage,
  localizeMecpCodes,
  mecpLanguageForAppLocale,
  type MecpParsed,
  tryParseMecp,
} from '@/renderer/lib/mecp/mecpMessages';
import {
  describeMecpTargetChannel,
  executeMecpRebroadcast,
  MECP_REBROADCAST_SETTINGS_KEY,
  parseMecpRebroadcastRules,
} from '@/renderer/lib/mecp/mecpRebroadcast';
import {
  resolveMecpSourceChannelName,
  sendMecpRebroadcastOnProtocol,
} from '@/renderer/lib/mecp/sendMecpRebroadcast';
import { MAX_MECP_SEEN_KEYS } from '@/renderer/lib/sessionMemoryCaps';
import type { MeshProtocol } from '@/renderer/lib/types';
import { INCIDENT_SEED_MAX_AGE_MS, useIncidentStore } from '@/renderer/stores/incidentStore';
import {
  isMecpSenderBlocked,
  mecpBlockKey,
  useMecpBlockStore,
} from '@/renderer/stores/mecpBlockStore';
import { type MessageRecord, wasMessageBulkLoaded } from '@/renderer/stores/messageStore';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';

export interface MecpWatcherProtocolSlice {
  protocol: MeshProtocol;
  messages: readonly MessageRecord[];
  ownNodeIds: ReadonlySet<number>;
  ownSenderId?: number | null;
  /**
   * MeshCom: treat `from === 0` with a non-empty senderName as own (local send before/without
   * callsign→node-id repair). Remote rows without from_call typically lack senderName.
   */
  zeroFromNamedSenderIsOwn?: boolean;
  /** Optional last-known position lookup for the message sender (map pins without GPS in freetext). */
  resolveLastKnown?: (senderId: string) => { lat: number; lon: number } | null;
}

function messageDedupKey(protocol: string, id: string): string {
  return `${protocol}:${id}`;
}

function mecpSenderIdForMessage(protocol: MeshProtocol, msg: MessageRecord): string {
  if (protocol === 'reticulum' && msg.reticulumSenderHash) {
    const hash = canonicalizeReticulumDestinationHash(msg.reticulumSenderHash);
    if (hash) return hash;
  }
  return String(msg.from);
}

/** Upsert into the Incident Command store (no alert/audit). Safe for hydrate + live paths. */
function upsertIncidentFromMessage(
  slice: MecpWatcherProtocolSlice,
  msg: MessageRecord,
  opts?: { fromSeed?: boolean; localOrigin?: boolean; quiet?: boolean },
): void {
  const parsed = tryParseMecp(msg.payload);
  if (parsed?.severity == null) return;
  const senderId = mecpSenderIdForMessage(slice.protocol, msg);
  const lastKnown = slice.resolveLastKnown?.(String(msg.from)) ?? null;
  const localOrigin = opts?.localOrigin === true;
  const beaconCancelToNode = localOrigin
    ? beaconCancelToNodeForMessage(slice.protocol, msg.to)
    : null;
  useIncidentStore.getState().upsertFromMecp({
    protocol: slice.protocol,
    parsed,
    senderId,
    senderName: msg.senderName,
    channel: msg.channelIndex != null ? String(msg.channelIndex) : null,
    messageId: msg.id,
    receivedAt: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
    lastKnown,
    fromSeed: opts?.fromSeed,
    ...(localOrigin ? { localOrigin: true } : {}),
    ...(beaconCancelToNode != null ? { beaconCancelToNode } : {}),
    ...(opts?.quiet ? { quiet: true } : {}),
  });
}

/** Own B01/B03 still update Incident Command (no alert). Other own traffic stays ignored. */
function isOwnBeaconControl(parsed: MecpParsed, own: boolean): boolean {
  return own && (isBeacon(parsed.codes) || isBeaconCancel(parsed.codes));
}

function isOwnMessage(
  msg: MessageRecord,
  ownNodeIds: ReadonlySet<number>,
  ownSenderId?: number | null,
  zeroFromNamedSenderIsOwn = false,
): boolean {
  // Persisted rows are stamped 'acked', including other stations.
  // Only in-flight or failed local sends are own by status.
  if (msg.status === 'sending' || msg.status === 'failed') return true;
  if (ownSenderId != null && msg.from === ownSenderId) return true;
  if (msg.from !== 0 && ownNodeIds.has(msg.from)) return true;
  // MeshCom local bubble: from stays 0 until callsign hashing repairs sender; senderName was
  // stamped on send. Do not treat bare from:0 (remote, no from_call) as own.
  if (
    zeroFromNamedSenderIsOwn &&
    msg.from === 0 &&
    typeof msg.senderName === 'string' &&
    msg.senderName.trim().length > 0
  ) {
    return true;
  }
  return false;
}

/** Own / history / S&F / tapback / invalid severity — neither audit nor alert. */
function shouldSkipMecpInboundHandling(
  msg: MessageRecord,
  parsed: MecpParsed,
  own: boolean,
): boolean {
  return (
    own ||
    Boolean(msg.isHistory) ||
    Boolean(msg.viaStoreForward) ||
    Boolean(msg.tapback) ||
    parsed.severity == null
  );
}

/** History path: silent incident upsert with seed age/tombstone guards; no alert/audit. */
function seedIncidentFromHistory(slice: MecpWatcherProtocolSlice, msg: MessageRecord): void {
  // Store applies this only to new reports; stale B03/ACKs must not mutate current incidents.
  if (
    typeof msg.timestamp === 'number' &&
    msg.timestamp > 0 &&
    Date.now() - msg.timestamp > INCIDENT_SEED_MAX_AGE_MS
  ) {
    return;
  }
  const parsed = tryParseMecp(msg.payload);
  if (!parsed) return;
  const own = isOwnMessage(
    msg,
    slice.ownNodeIds,
    slice.ownSenderId,
    slice.zeroFromNamedSenderIsOwn,
  );
  if (shouldSkipMecpInboundHandling(msg, parsed, own)) {
    // Keep a recent own beacon so the originator can still cancel it (incl. from:0 local).
    if (isOwnBeaconControl(parsed, own) && !msg.tapback && !msg.viaStoreForward) {
      upsertIncidentFromMessage(slice, msg, { fromSeed: true, localOrigin: true });
    }
    return;
  }
  if (
    isMecpSenderBlocked(slice.protocol, String(msg.from), msg.reticulumSenderHash) ||
    isFullyBlockedRecord(slice, msg)
  ) {
    return;
  }
  upsertIncidentFromMessage(slice, msg, { fromSeed: true });
}

/**
 * A fully blocked sender (Block from Node Detail / Reticulum contacts) is treated like an
 * MECP-blocked one. Rows that reached the store before the block still get no incident.
 */
function isFullyBlockedRecord(slice: MecpWatcherProtocolSlice, msg: MessageRecord): boolean {
  return isChatMessageSenderBlocked(
    slice.protocol,
    {
      sender_id: msg.from,
      sender_name: msg.senderName,
      channel: msg.channelIndex,
      reticulum_sender_hash: msg.reticulumSenderHash,
    },
    slice.ownSenderId ?? undefined,
  );
}

function loadRules() {
  try {
    const raw = getAppSettingsRaw();
    if (!raw) return parseMecpRebroadcastRules([]);
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parseMecpRebroadcastRules(parsed[MECP_REBROADCAST_SETTINGS_KEY]);
  } catch (e: unknown) {
    console.debug('[renderer/hooks/useMecpAlertWatcher] catch:', e);

    return parseMecpRebroadcastRules([]);
  }
}

async function appendAudit(entry: {
  protocol: string;
  severity: number | null;
  drill: boolean;
  from?: string;
  channel?: number | string;
  payload: string;
  decoded?: string;
  direction?: 'received' | 'rebroadcast';
  toProtocol?: string;
  toChannel?: number | string;
  bidirectional?: boolean;
  messageId?: string;
  blocked?: boolean;
}): Promise<void> {
  await window.electronAPI.mecp.appendReceived(entry);
}

function fireAlert(
  slice: MecpWatcherProtocolSlice,
  msg: MessageRecord,
  parsed: MecpParsed,
  mutedViews: ReadonlySet<string>,
): void {
  if (parsed.severity == null) return;
  const viewKey = chatViewKeyForMessage(
    {
      channel: msg.channelIndex,
      to: msg.to,
      sender_id: msg.from,
      reticulum_sender_hash: msg.reticulumSenderHash,
    },
    slice.protocol,
    slice.ownNodeIds,
  );
  triggerMecpAlert({
    severity: parsed.severity,
    isDrill: parsed.isDrill,
    senderLabel: msg.senderName ?? String(msg.from),
    viewKey,
    mutedViews,
    notifyHiddenWindow: true,
    dedupeKey: messageDedupKey(slice.protocol, msg.id),
  });
}

async function processNewMessages(
  seen: Set<string>,
  alerted: Set<string>,
  inFlight: Set<string>,
  slice: MecpWatcherProtocolSlice,
): Promise<void> {
  const lang = getCachedMecpLanguage(mecpLanguageForAppLocale(i18n.language || 'en'));
  const mutedViews = loadMutedViews(slice.protocol);

  for (const msg of slice.messages) {
    const key = messageDedupKey(slice.protocol, msg.id);
    if (seen.has(key) || inFlight.has(key)) continue;
    // DB hydration often lands after mount (identity resolves on connect / sidecar start).
    if (wasMessageBulkLoaded(msg)) {
      seedIncidentFromHistory(slice, msg);
      seen.add(key);
      continue;
    }

    const parsed = tryParseMecp(msg.payload);
    if (!parsed) {
      seen.add(key);
      continue;
    }

    const own = isOwnMessage(
      msg,
      slice.ownNodeIds,
      slice.ownSenderId,
      slice.zeroFromNamedSenderIsOwn,
    );
    if (shouldSkipMecpInboundHandling(msg, parsed, own)) {
      // Record our own beacon so Resolve can transmit B03. History/S&F/tapback stay skipped.
      if (
        isOwnBeaconControl(parsed, own) &&
        !msg.isHistory &&
        !msg.viaStoreForward &&
        !msg.tapback
      ) {
        upsertIncidentFromMessage(slice, msg, { localOrigin: true });
      }
      seen.add(key);
      continue;
    }

    const decoded = localizeMecpCodes(parsed, lang);

    const senderId = mecpSenderIdForMessage(slice.protocol, msg);
    const legacyNumericSenderId = String(msg.from);
    const senderLabel = msg.senderName ?? senderId;
    // Blocked senders are audited only: no incident, alert, or rebroadcast.
    const blocked =
      isMecpSenderBlocked(slice.protocol, senderId, legacyNumericSenderId) ||
      isFullyBlockedRecord(slice, msg);

    // Claim before any await so concurrent effect runs cannot double-process.
    inFlight.add(key);

    if (!blocked && !alerted.has(key)) {
      alerted.add(key);
      // Decide before the upsert so a throttled report is recorded already seen (never dropped).
      const decision = parsed.isDrill
        ? null
        : recordMecpAlert(mecpBlockKey(slice.protocol, senderId));
      const quiet = decision?.alert === false;
      upsertIncidentFromMessage(slice, msg, quiet ? { quiet: true } : undefined);
      if (!quiet) fireAlert(slice, msg, parsed, mutedViews);
      if (decision?.notify) {
        const protocol = slice.protocol;
        notifyMecpAlertsSuppressed(decision.notify, senderLabel, () => {
          useMecpBlockStore.getState().block(protocol, senderId, senderLabel);
        });
      }
    } else if (!blocked) {
      upsertIncidentFromMessage(slice, msg);
    }

    try {
      await appendAudit({
        protocol: slice.protocol,
        severity: parsed.severity,
        drill: parsed.isDrill,
        from: msg.senderName ?? String(msg.from),
        channel: msg.channelIndex,
        payload: msg.payload,
        decoded,
        direction: 'received',
        messageId: msg.id,
        ...(blocked ? { blocked: true } : {}),
      });
    } catch (e) {
      console.warn('mcL0752 [useMecpAlertWatcher] appendReceived failed', e);
      // Drop claim so a later store update can retry the audit (alert already fired once).
      inFlight.delete(key);
      continue;
    }

    inFlight.delete(key);
    seen.add(key);

    // Meshtastic, MeshCore and Reticulum LXMF can be rebroadcast sources here.
    // RRC room MECP is handled separately via handleRrcMecpInbound.
    if (!blocked) {
      void executeMecpRebroadcast(
        {
          protocol: slice.protocol,
          channelIndex: msg.channelIndex,
          payload: msg.payload,
          receivedVia: msg.receivedVia,
          isOwn: own,
          isDrill: parsed.isDrill,
          isHistory: msg.isHistory,
          viaStoreForward: msg.viaStoreForward,
          senderLabel: msg.senderName ?? String(msg.from),
          sourceChannelName: resolveMecpSourceChannelName(slice.protocol, msg.channelIndex),
          reticulumSenderHash: msg.reticulumSenderHash,
        },
        loadRules(),
        async (target, payload) => {
          await sendMecpRebroadcastOnProtocol(target, payload);
          // Follow-up bridge notice is plain text — audit only the MECP wire payload.
          if (!tryParseMecp(payload)) return;
          try {
            await appendAudit({
              protocol: slice.protocol,
              severity: parsed.severity,
              drill: parsed.isDrill,
              from: msg.senderName ?? String(msg.from),
              channel: msg.channelIndex,
              payload,
              decoded,
              direction: 'rebroadcast',
              toProtocol: target.protocol,
              toChannel: describeMecpTargetChannel(target),
              bidirectional: target.bidirectional,
              messageId: msg.id,
            });
          } catch (e) {
            console.warn('mcL0753 [useMecpAlertWatcher] rebroadcast audit failed', e);
          }
        },
      );
    }
  }
}

const EMPTY_MESHCOM_MECP_SLICE: MecpWatcherProtocolSlice = {
  protocol: 'meshcom',
  messages: [],
  ownNodeIds: new Set(),
};

/**
 * Bound the watcher's dedup sets. Once either set passes `max`, keep only keys whose message is
 * still in a live slice (anything evicted from memory cannot re-enter as a live message;
 * bulk-loaded history is ignored via `wasMessageBulkLoaded`). There is deliberately no further
 * hard cap: every remaining key is live and already bounded by the per-store in-memory caps, and
 * evicting a live key would make the watcher treat that message as new (duplicate audit row and
 * rebroadcast).
 */
export function pruneMecpDedupSets(
  seen: Set<string>,
  alerted: Set<string>,
  liveKeys: ReadonlySet<string>,
  max: number = MAX_MECP_SEEN_KEYS,
): void {
  if (seen.size <= max && alerted.size <= max) return;
  for (const set of [seen, alerted]) {
    for (const key of set) {
      if (!liveKeys.has(key)) set.delete(key);
    }
  }
}

/**
 * Mount once from App. Watches per-protocol message stores for new inbound MECP:
 * audit log, severity-aware alerts, optional RF rebroadcast.
 */
export function useMecpAlertWatcher(
  meshtastic: MecpWatcherProtocolSlice,
  meshcore: MecpWatcherProtocolSlice,
  reticulum: MecpWatcherProtocolSlice,
  meshcom: MecpWatcherProtocolSlice = EMPTY_MESHCOM_MECP_SLICE,
): void {
  const seenRef = useRef<Set<string> | null>(null);
  const alertedRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef<Set<string>>(new Set());
  const seededRef = useRef(false);
  // Prune trigger. Starts at the base cap; after a prune it moves above the live set so a legitimately
  // large live set (several busy protocols) is not rescanned on every store update.
  const pruneAtRef = useRef(MAX_MECP_SEEN_KEYS);

  // Seed once from the current snapshot so hydration does not alert/audit.
  // Still upsert recent non-own incidents silently so the Incident tab has a COP on cold start (S4).
  useEffect(() => {
    if (seededRef.current) return;
    const seed = new Set<string>();
    for (const slice of [meshtastic, meshcore, reticulum, meshcom]) {
      for (const msg of slice.messages) {
        seed.add(messageDedupKey(slice.protocol, msg.id));
        seedIncidentFromHistory(slice, msg);
      }
    }
    seenRef.current = seed;
    seededRef.current = true;
  }, [meshtastic, meshcore, reticulum, meshcom]);

  useEffect(() => {
    const seen = seenRef.current;
    if (!seen || !seededRef.current) return;
    const alerted = alertedRef.current;
    const inFlight = inFlightRef.current;
    void (async () => {
      await processNewMessages(seen, alerted, inFlight, meshtastic);
      await processNewMessages(seen, alerted, inFlight, meshcore);
      await processNewMessages(seen, alerted, inFlight, reticulum);
      await processNewMessages(seen, alerted, inFlight, meshcom);
      if (seen.size > pruneAtRef.current || alerted.size > pruneAtRef.current) {
        const liveKeys = new Set<string>();
        for (const slice of [meshtastic, meshcore, reticulum, meshcom]) {
          for (const msg of slice.messages) liveKeys.add(messageDedupKey(slice.protocol, msg.id));
        }
        for (const key of inFlight) liveKeys.add(key);
        pruneMecpDedupSets(seen, alerted, liveKeys, pruneAtRef.current);
        pruneAtRef.current = Math.max(
          MAX_MECP_SEEN_KEYS,
          Math.max(seen.size, alerted.size) + MAX_MECP_SEEN_KEYS / 2,
        );
      }
    })();
  }, [
    meshtastic.messages,
    meshcore.messages,
    reticulum.messages,
    meshcom.messages,
    meshtastic,
    meshcore,
    reticulum,
    meshcom,
  ]);
}
