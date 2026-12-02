import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useMeshcomBroadcastChannels } from '@/renderer/hooks/useMeshcomBroadcastChannels';
import { useMeshcoreRoomCredentialRevision } from '@/renderer/hooks/useMeshcoreRoomCredentialRevision';
import { useMeshcoreRoomSessionRevision } from '@/renderer/hooks/useMeshcoreRoomSessionRevision';
import { useProtocolTargetFilter } from '@/renderer/hooks/useProtocolTargetFilter';
import type { ProtocolFilterProtocol } from '@/renderer/lib/protocolFilterStorage';
import {
  formatScheduledBroadcastChannelLabel,
  formatScheduledBroadcastRrcRoomLabel,
  resolveRrcHubDisplayLabel,
} from '@/renderer/lib/scheduledBroadcasts/channelLabel';
import { SCHEDULED_BROADCAST_MAX_TARGETS } from '@/renderer/lib/scheduledBroadcasts/constants';
import { formatScheduledBroadcastIdentityLegend } from '@/renderer/lib/scheduledBroadcasts/identityLabel';
import { isScheduledBroadcastMeshcoreRoomEligible } from '@/renderer/lib/scheduledBroadcasts/meshcoreRoomEligibility';
import { useConnectionStore } from '@/renderer/stores/connectionStore';
import { useDeviceStore } from '@/renderer/stores/deviceStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { useLiveChannelKeyStore } from '@/renderer/stores/liveChannelKeyStore';
import { useNodeStore } from '@/renderer/stores/nodeStore';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import { useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';
import type { ScheduledBroadcastTarget } from '@/shared/scheduledBroadcastTypes';
import { touch } from '@/shared/touch';

import { ProtocolFilterChips } from '../ui/ProtocolFilterChips';

const FALLBACK_CHANNEL_INDEXES = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const PROTOCOL_FILTER_STORAGE_KEY = 'mesh-client:scheduledBroadcasts:targetFilter';

/** Picker protocol bucket for a target kind. */
function protocolOfKind(kind: ScheduledBroadcastTarget['kind']): ProtocolFilterProtocol {
  if (kind === 'meshtastic-channel') return 'meshtastic';
  if (kind === 'meshcore-channel' || kind === 'meshcore-room') return 'meshcore';
  if (kind === 'rrc-room') return 'reticulum';
  return 'meshcom';
}

function targetKey(t: ScheduledBroadcastTarget): string {
  if (t.kind === 'meshtastic-channel' || t.kind === 'meshcore-channel') {
    if (t.channelKey) return `${t.kind}:${t.identityId}:key:${t.channelKey}`;
    return `${t.kind}:${t.identityId}:${t.channelIndex}`;
  }
  if (t.kind === 'meshcom-channel') {
    return `${t.kind}:${t.identityId}:${t.grcId ?? 0}`;
  }
  if (t.kind === 'meshcore-room') {
    return `${t.kind}:${t.identityId}:${t.roomPubKeyHex}`;
  }
  return `${t.kind}:${t.identityId}:${t.hubDestHash}:${t.room}`;
}

/**
 * Exact key match, or — when the live channel map is unavailable — match a saved keyed
 * channel target to a fallback slot candidate by identity + channelIndex so the same
 * channel cannot be added twice.
 */
function matchesCandidate(
  saved: ScheduledBroadcastTarget,
  candidate: ScheduledBroadcastTarget,
  liveUnavailable: boolean,
): boolean {
  if (targetKey(saved) === targetKey(candidate)) return true;
  if (!liveUnavailable) return false;
  if (
    (saved.kind !== 'meshtastic-channel' && saved.kind !== 'meshcore-channel') ||
    saved.kind !== candidate.kind
  ) {
    return false;
  }
  return (
    saved.identityId === candidate.identityId &&
    saved.channelIndex === candidate.channelIndex &&
    candidate.channelKey == null
  );
}

export interface ScheduledBroadcastTargetPickerProps {
  targets: ScheduledBroadcastTarget[];
  onChange: (targets: ScheduledBroadcastTarget[]) => void;
}

export function ScheduledBroadcastTargetPicker({
  targets,
  onChange,
}: ScheduledBroadcastTargetPickerProps) {
  const { t } = useTranslation();
  const identities = useIdentityStore((s) => s.identities);
  const devices = useDeviceStore((s) => s.devices);
  const nodesByIdentity = useNodeStore((s) => s.nodes);
  // Tick so identity legends re-render when RF/MQTT status changes (helpers use getConnection).
  const connectionLegendTick = useConnectionStore((s) =>
    Object.values(s.connections)
      .map((c) => `${c.identityId}:${c.status}:${c.mqttStatus}`)
      .sort()
      .join('|'),
  );
  const liveByProtocol = useLiveChannelKeyStore((s) => s.byProtocol);
  const meshcomChannels = useMeshcomBroadcastChannels();
  const rrcHub = useRrcSessionStore((s) => s.hubDestHash);
  const rrcRooms = useRrcSessionStore((s) => s.rooms);
  const rrcHubs = useRrcHubStore((s) => s.hubs);
  // Re-filter MeshCore rooms when login/logout or Forget/save password changes eligibility.
  const roomSessionRevision = useMeshcoreRoomSessionRevision();
  const roomCredentialRevision = useMeshcoreRoomCredentialRevision();
  const rrcIdentityId = useMemo(
    () => Object.values(identities).find((i) => i.protocol.type === 'reticulum')?.id,
    [identities],
  );

  const { candidates, liveUnavailableByIdentity } = useMemo(() => {
    // Re-read canPost / guest credentials after login/logout or credential set/clear.
    touch(roomSessionRevision);
    touch(roomCredentialRevision);
    const list: ScheduledBroadcastTarget[] = [];
    const liveUnavailable = new Map<string, boolean>();

    for (const identity of Object.values(identities)) {
      const protocolId = identity.protocol.type;
      if (protocolId === 'meshcom') {
        // MeshCom has no BBS rooms: ALL (*) + GRC group ids are its broadcast channels.
        for (const channel of meshcomChannels) {
          const partial = {
            kind: 'meshcom-channel',
            identityId: identity.id,
            grcId: channel.index,
          } as const;
          list.push({
            ...partial,
            label: formatScheduledBroadcastChannelLabel(partial, t),
            enabled: true,
          });
        }
        continue;
      }
      if (protocolId !== 'meshtastic' && protocolId !== 'meshcore') continue;
      const kind = protocolId === 'meshtastic' ? 'meshtastic-channel' : 'meshcore-channel';
      const nodes = nodesByIdentity[identity.id] ?? {};
      const rooms =
        protocolId === 'meshcore'
          ? Object.values(nodes).filter(
              (n) =>
                n.hwModel === 'Room' &&
                n.publicKeyHex &&
                isScheduledBroadcastMeshcoreRoomEligible(n.nodeId),
            )
          : [];
      const live = liveByProtocol[protocolId];
      const noLive = !live;
      liveUnavailable.set(identity.id, noLive);
      const channelIndexes = live
        ? Object.keys(live.keyByIndex)
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 0)
            .sort((a, b) => a - b)
        : [...FALLBACK_CHANNEL_INDEXES];

      const device = devices[identity.id];
      for (const channelIndex of channelIndexes) {
        const channelKey = live?.keyByIndex[channelIndex];
        const partial = {
          kind,
          identityId: identity.id,
          channelIndex,
          ...(channelKey ? { channelKey } : {}),
        } as const;
        list.push({
          ...partial,
          label: formatScheduledBroadcastChannelLabel(partial, t, device),
          enabled: true,
        });
      }
      for (const room of rooms) {
        const pub = room.publicKeyHex ?? '';
        if (!pub) continue;
        list.push({
          kind: 'meshcore-room',
          identityId: identity.id,
          label: room.longName || room.shortName || pub.slice(0, 8),
          enabled: true,
          roomPubKeyHex: pub.toLowerCase(),
          roomNodeId: room.nodeId,
        });
      }
    }

    if (rrcIdentityId && rrcHub) {
      const hubDisplayName = resolveRrcHubDisplayLabel(
        rrcHub,
        rrcHubs.get(rrcHub.toLowerCase())?.display_name,
      );
      for (const room of rrcRooms.keys()) {
        const partial = {
          kind: 'rrc-room' as const,
          identityId: rrcIdentityId,
          hubDestHash: rrcHub,
          room,
        };
        list.push({
          ...partial,
          label: formatScheduledBroadcastRrcRoomLabel(partial, t, hubDisplayName),
          enabled: true,
        });
      }
    }

    return { candidates: list, liveUnavailableByIdentity: liveUnavailable };
  }, [
    identities,
    devices,
    nodesByIdentity,
    liveByProtocol,
    meshcomChannels,
    rrcHub,
    rrcRooms,
    rrcHubs,
    rrcIdentityId,
    roomSessionRevision,
    roomCredentialRevision,
    t,
  ]);

  const availableProtocols = useMemo(() => {
    const out = new Set<ProtocolFilterProtocol>();
    for (const candidate of candidates) out.add(protocolOfKind(candidate.kind));
    return [...out];
  }, [candidates]);

  const {
    effectiveFilter,
    available: filterableProtocols,
    visible: visibleCandidates,
    onFilterChange,
  } = useProtocolTargetFilter({
    storageKey: PROTOCOL_FILTER_STORAGE_KEY,
    candidates,
    protocolOf: (candidate: ScheduledBroadcastTarget) => protocolOfKind(candidate.kind),
  });

  const filterable = availableProtocols.length > 1 ? filterableProtocols : availableProtocols;
  const rrcVisibleCandidates = visibleCandidates.filter((c) => c.kind === 'rrc-room');

  const isSelected = (candidate: ScheduledBroadcastTarget): boolean => {
    const liveUnavailable = liveUnavailableByIdentity.get(candidate.identityId) === true;
    return targets.some((saved) => matchesCandidate(saved, candidate, liveUnavailable));
  };

  // Saved targets not represented by a currently visible candidate. Filtering a protocol out must
  // never hide a selected target: it moves to the Saved targets fieldset so it can be toggled off.
  const hiddenSavedTargets = useMemo(
    () =>
      targets.filter(
        (saved) =>
          !visibleCandidates.some((candidate) => {
            const liveUnavailable = liveUnavailableByIdentity.get(candidate.identityId) === true;
            return matchesCandidate(saved, candidate, liveUnavailable);
          }),
      ),
    [targets, visibleCandidates, liveUnavailableByIdentity],
  );

  const toggle = (candidate: ScheduledBroadcastTarget) => {
    const liveUnavailable = liveUnavailableByIdentity.get(candidate.identityId) === true;
    if (isSelected(candidate)) {
      onChange(targets.filter((x) => !matchesCandidate(x, candidate, liveUnavailable)));
      return;
    }
    if (targets.length >= SCHEDULED_BROADCAST_MAX_TARGETS) return;
    onChange([...targets, { ...candidate, enabled: true }]);
  };

  const removeSaved = (saved: ScheduledBroadcastTarget) => {
    const key = targetKey(saved);
    onChange(targets.filter((x) => targetKey(x) !== key));
  };

  const channelIdentities = Object.values(identities).filter(
    (identity) =>
      identity.protocol.type === 'meshtastic' ||
      identity.protocol.type === 'meshcore' ||
      identity.protocol.type === 'meshcom',
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-ink-300 text-label">{t('scheduledBroadcasts.targetsHint')}</p>
      {filterable.length > 1 ? (
        <ProtocolFilterChips
          value={effectiveFilter}
          onChange={onFilterChange}
          available={filterable}
        />
      ) : null}
      {hiddenSavedTargets.length > 0 ? (
        <fieldset className="border-ink-700 rounded-card border p-2">
          <legend className="text-ink-200 text-label px-1">
            {t('scheduledBroadcasts.savedTargets')}
          </legend>
          <ul className="flex flex-col gap-1">
            {hiddenSavedTargets.map((saved) => {
              const key = targetKey(saved);
              const id = `sb-saved-${key}`;
              const displayLabel =
                saved.kind === 'meshtastic-channel' ||
                saved.kind === 'meshcore-channel' ||
                saved.kind === 'meshcom-channel'
                  ? formatScheduledBroadcastChannelLabel(saved, t, devices[saved.identityId])
                  : saved.kind === 'rrc-room'
                    ? formatScheduledBroadcastRrcRoomLabel(saved, t)
                    : saved.label;
              return (
                <li key={key}>
                  <label htmlFor={id} className="text-label text-ink-100 flex items-center gap-2">
                    <input
                      id={id}
                      type="checkbox"
                      checked
                      onChange={() => {
                        removeSaved(saved);
                      }}
                      aria-label={displayLabel}
                    />
                    {displayLabel}
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}
      {channelIdentities.map((identity) => {
        const protocolId = identity.protocol.type;
        if (protocolId !== 'meshtastic' && protocolId !== 'meshcore' && protocolId !== 'meshcom') {
          return null;
        }
        const identityCandidates = visibleCandidates.filter((c) => c.identityId === identity.id);
        if (identityCandidates.length === 0) return null;
        return (
          <fieldset
            key={identity.id}
            data-sb-conn={connectionLegendTick}
            className="border-ink-700 rounded-card border p-2"
          >
            <legend className="text-ink-200 text-label px-1">
              {formatScheduledBroadcastIdentityLegend(identity, t)}
            </legend>
            <ul className="flex flex-col gap-1">
              {identityCandidates.map((candidate) => {
                const key = targetKey(candidate);
                const id = `sb-target-${key}`;
                const roomPrefix =
                  candidate.kind === 'meshcore-room'
                    ? `${t('scheduledBroadcasts.targetKind.meshcoreRoom')}: `
                    : '';
                return (
                  <li key={key}>
                    <label htmlFor={id} className="text-label text-ink-100 flex items-center gap-2">
                      <input
                        id={id}
                        type="checkbox"
                        checked={isSelected(candidate)}
                        onChange={() => {
                          toggle(candidate);
                        }}
                        aria-label={candidate.label}
                      />
                      {roomPrefix}
                      {candidate.label}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
        );
      })}
      {rrcIdentityId && rrcHub && rrcVisibleCandidates.length > 0 ? (
        <fieldset className="border-ink-700 rounded-card border p-2">
          <legend className="text-ink-200 text-label px-1">
            {t('scheduledBroadcasts.targetKind.rrcRoom')}
          </legend>
          <ul className="flex flex-col gap-1">
            {rrcVisibleCandidates.map((candidate) => {
              const key = targetKey(candidate);
              const id = `sb-target-${key}`;
              return (
                <li key={key}>
                  <label htmlFor={id} className="text-label text-ink-100 flex items-center gap-2">
                    <input
                      id={id}
                      type="checkbox"
                      checked={isSelected(candidate)}
                      onChange={() => {
                        toggle(candidate);
                      }}
                      aria-label={candidate.label}
                    />
                    {candidate.label}
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : null}
    </div>
  );
}
