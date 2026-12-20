/**
 * Virtualized raw RF / mesh packet log. Shown on the **Sniffer** tab in the UI; keyboard shortcuts
 * help refers to it as **Packet Sniffer** (component name retains RawPacket* for code consistency).
 */
/* eslint-disable react-hooks/incompatible-library */
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Check, Play } from 'lucide-react-motion';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DIAGNOSTICS_SNIFFER_DOCS_URL } from '../../shared/docsSite';
import { formatLogTimeOfDay } from '../../shared/formatLogTimestamp';
import { bytesToHex as toHex } from '../../shared/hexBytes';
import type { NodeHashCandidate } from '../../shared/meshcoreNodeHash';
import {
  meshCoreTransportCodeMatchesRegion,
  parseMeshCoreRfPacket,
} from '../../shared/meshcoreRfPacketParse';
import {
  MESHCORE_PAYLOAD_TYPE_ANON_REQ_NIBBLE,
  MESHCORE_PAYLOAD_TYPE_CONTROL_NIBBLE,
  MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE,
  MESHCORE_PAYLOAD_TYPE_RESPONSE_NIBBLE,
} from '../../shared/meshcoreRfPath';
import {
  createChatScrollAdjustPredicate,
  createStableChatMeasureElement,
  pruneVirtualizerItemSizeCache,
  VIRTUALIZER_SCROLL_END_THRESHOLD,
} from '../lib/chatScrollUtils';
import { formatRawPacketRelativeTime } from '../lib/formatRawPacketRelativeTime';
import type { RxPacketEntry } from '../lib/meshcore/meshcoreHookTypes';
import { normalizeMeshcoreFloodScopeHashtag } from '../lib/meshcoreFloodScope';
import {
  formatMeshtasticRawPacketExpandDebugLine,
  parseMeshtasticRawPacketExpand,
} from '../lib/meshtastic/meshtasticRawPacketExpand';
import { getNodeTypeIcon } from '../lib/nodeIcons';
import {
  meshcoreRawPacketSenderColumnText,
  reticulumDestinationColumnText,
} from '../lib/nodeLongNameOrHex';
import {
  buildRawPacketVirtualizerKeys,
  type MeshcomRawPacketEntry,
  type MeshtasticRawPacketEntry,
  type ReticulumRawPacketEntry,
} from '../lib/rawPacketLogConstants';
import {
  DEFAULT_RAW_PACKET_SORT,
  type RawPacketSortColumn,
  type RawPacketSortDirection,
  type RawPacketSortState,
  sortMeshcomPackets,
  sortMeshcorePackets,
  sortMeshtasticPackets,
  sortReticulumPackets,
} from '../lib/rawPacketLogSort';
import { registerReticulumDestinationHash, reticulumHashToNodeId } from '../lib/reticulum/destHash';
import { formatReticulumWireEnumLabel } from '../lib/reticulum/reticulumRawPacketLog';
import type { Translate } from '../lib/translateTypes';
import { ListInsightsToggle } from './charts/ListInsightsToggle';
import { ListWithInsights } from './charts/ListWithInsights';
import { PacketLogInsights } from './charts/PacketLogInsights';
import { MeshcoreDecodedDetails } from './MeshcoreDecodedDetails';
import { RawPacketPathChain } from './RawPacketPathChain';
import { TopTalkersCard } from './TopTalkersCard';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { INPUT_BOX_SM_CLASS } from './ui/formClasses';

const ROUTE_LABEL: Record<string, string> = {
  FLOOD: 'FLOOD',
  DIRECT: 'DIRECT',
  TRANSPORT_FLOOD: 'T_FLOOD',
  TRANSPORT_DIRECT: 'T_DIRECT',
};

/** Sender column: Meshtastic long names can be ~36 chars; flex so the row shares space without a 120px cap. */
const RAW_PACKET_NAME_COL = 'min-w-0 flex-1 max-w-[min(28rem,50vw)]';

const MESHCORE_ROUTE_BAR: Record<string, string> = {
  FLOOD: 'border-l-indigo-500',
  TRANSPORT_FLOOD: 'border-l-indigo-400',
  DIRECT: 'border-l-green-500',
  TRANSPORT_DIRECT: 'border-l-green-400',
};

const MESHCORE_PAYLOAD_BADGE: Record<string, string> = {
  ADVERT: 'bg-green-900/60 text-green-300',
  TXT_MSG: 'bg-orange-900/50 text-orange-200',
  GRP_TXT: 'bg-yellow-900/50 text-yellow-200',
  REQ_RESP: 'bg-purple-900/50 text-purple-200',
  TRACE: 'bg-cyan-900/50 text-cyan-200',
};

function meshcoreRouteBarClass(route: string | null): string {
  if (!route) return 'border-l-ink-700';
  return MESHCORE_ROUTE_BAR[route] ?? 'border-l-ink-600';
}

function meshcoreRouteBarTooltip(route: string | null, t: Translate): string {
  if (route === 'FLOOD' || route === 'TRANSPORT_FLOOD') {
    return t('rawPacketLog.routeBarFloodTooltip');
  }
  if (route === 'DIRECT' || route === 'TRANSPORT_DIRECT') {
    return t('rawPacketLog.routeBarDirectTooltip');
  }
  return t('rawPacketLog.routeBarUnknownTooltip');
}

function meshcorePayloadBadgeClass(payload: string | null): string {
  if (!payload) return 'bg-ink-700 text-ink-400';
  return MESHCORE_PAYLOAD_BADGE[payload] ?? 'bg-ink-700 text-ink-200';
}

function meshtasticPortBadgeClass(portLabel: string): string {
  if (portLabel.includes('TEXT')) return 'bg-orange-900/50 text-orange-200';
  if (portLabel.includes('TELEMETRY')) return 'bg-cyan-900/50 text-cyan-200';
  if (portLabel.includes('POSITION')) return 'bg-green-900/50 text-green-300';
  return 'bg-ink-700 text-ink-200';
}

function meshcomKindBadgeClass(kind: MeshcomRawPacketEntry['kind']): string {
  if (kind === 'msg') return 'bg-orange-900/50 text-orange-200';
  if (kind === 'pos') return 'bg-green-900/50 text-green-300';
  if (kind === 'tele') return 'bg-cyan-900/50 text-cyan-200';
  if (kind === 'ack') return 'bg-purple-900/50 text-purple-200';
  return 'bg-ink-700 text-ink-200';
}

function meshcomDigiPathLabel(origin: string, digis: readonly string[]): string {
  const parts = [origin, ...digis].map((s) => s.trim()).filter((s) => s.length > 0);
  return parts.length > 0 ? parts.join(' → ') : '';
}

function PacketTypeBadge({
  label,
  className,
  tooltip,
}: {
  label: string;
  className: string;
  tooltip?: string;
}) {
  return (
    <span
      className={`text-2xs shrink-0 rounded px-1.5 py-0.5 font-semibold ${className}`}
      title={tooltip ?? label}
    >
      {label}
    </span>
  );
}

function meshcoreDeviceTypeTooltip(hwModel: string | undefined, t: Translate): string {
  if (hwModel === 'Repeater') return t('rawPacketLog.deviceTypeRepeaterTooltip');
  if (hwModel === 'Room') return t('rawPacketLog.deviceTypeRoomTooltip');
  if (hwModel === 'Sensor') return t('rawPacketLog.deviceTypeSensorTooltip');
  if (hwModel === 'Chat') return t('rawPacketLog.deviceTypeChatTooltip');
  return '';
}

function MeshcoreNodeTypeIcon({
  hwModel,
  tooltip,
}: {
  hwModel: string | undefined;
  tooltip: string;
}) {
  const path = hwModel ? getNodeTypeIcon(hwModel) : null;
  if (!path || !tooltip) return null;
  return (
    <span title={tooltip} className="inline-flex shrink-0">
      <svg
        aria-hidden
        className="h-3.5 w-3.5 text-cyan-300/80"
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <path d={path} />
      </svg>
    </span>
  );
}

function ColumnHeaderLabel({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <span className="text-muted" title={tooltip}>
      {label}
    </span>
  );
}

function SortableColumnHeader({
  label,
  column,
  sort,
  onSort,
  className = '',
  tooltip,
}: {
  label: string;
  column: RawPacketSortColumn;
  sort: RawPacketSortState;
  onSort: (column: RawPacketSortColumn) => void;
  className?: string;
  tooltip: string;
}) {
  const { t } = useTranslation();
  const active = sort.column === column;
  const directionLabel = active
    ? sort.direction === 'asc'
      ? t('rawPacketLog.sortAscending')
      : t('rawPacketLog.sortDescending')
    : t('rawPacketLog.sortAscending');
  const title = active
    ? t('rawPacketLog.sortColumnActiveTooltip', { column: label, direction: directionLabel })
    : tooltip;
  return (
    <button
      type="button"
      className={`text-muted hover:text-ink-300 ${active ? 'text-ink-200' : ''} ${className}`}
      aria-label={t('rawPacketLog.sortByColumn', { column: label })}
      title={title}
      onClick={() => {
        onSort(column);
      }}
    >
      {label}
      {active ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : ''}
    </button>
  );
}

function FilterChip({
  label,
  active,
  onToggle,
  tooltip,
}: {
  label: string;
  active: boolean;
  onToggle: () => void;
  tooltip: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      title={tooltip}
      onClick={onToggle}
      className={`text-2xs shrink-0 rounded-full border px-2 py-0.5 font-medium transition-colors ${
        active
          ? 'border-cyan-600/70 bg-cyan-950/60 text-cyan-200'
          : 'border-ink-600 bg-ink-800 text-ink-400 hover:border-ink-500 hover:text-ink-300'
      }`}
    >
      {label}
    </button>
  );
}

function formatReticulumDestinationLabel(
  destinationHash: string | null | undefined,
  getNodeLabel: (nodeId: number) => string,
): string | null {
  if (typeof reticulumDestinationColumnText !== 'function') return null;
  return reticulumDestinationColumnText(destinationHash, getNodeLabel, reticulumHashToNodeId);
}

function formatTs(ts: number): string {
  return formatLogTimeOfDay(ts);
}

function innerPayloadFirstU32Hex(inner: Uint8Array): { be: string; le: string } | null {
  if (inner.length < 4) return null;
  const dv = new DataView(inner.buffer, inner.byteOffset, inner.byteLength);
  const be = (dv.getUint32(0, false) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const le = (dv.getUint32(0, true) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  return { be, le };
}

function hexByte(byte: number): string {
  return byte.toString(16).padStart(2, '0');
}

function readU32LEAt(bytes: Uint8Array, offset: number): number | null {
  if (offset + 4 > bytes.length) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(offset, true);
}

function toSignedI8(byte: number): number {
  return byte > 127 ? byte - 256 : byte;
}

function MeshcoreExpandedDetails({
  p,
  floodScopeHashtag,
}: {
  p: RxPacketEntry;
  floodScopeHashtag?: string;
}) {
  const { t } = useTranslation();
  const [regionMatch, setRegionMatch] = useState<boolean | null>(null);
  const tag = floodScopeHashtag?.trim();
  const canRegionMatch = Boolean(tag && p.transportScopeCode != null && p.parseOk);

  useEffect(() => {
    if (!canRegionMatch || !tag || p.transportScopeCode == null) {
      return;
    }
    const reparsed = parseMeshCoreRfPacket(p.raw);
    if (!reparsed.ok) {
      return;
    }
    let cancelled = false;
    void meshCoreTransportCodeMatchesRegion(
      normalizeMeshcoreFloodScopeHashtag(tag),
      reparsed.payloadTypeNibble,
      reparsed.innerPayload,
      p.transportScopeCode,
    ).then((match) => {
      if (!cancelled) setRegionMatch(match);
    });
    return () => {
      cancelled = true;
    };
  }, [canRegionMatch, floodScopeHashtag, p, tag]);

  const regionMatchDisplay = canRegionMatch ? regionMatch : null;

  if (!p.parseOk) return null;
  const reparsed = parseMeshCoreRfPacket(p.raw);
  const innerWords =
    reparsed.ok && reparsed.innerPayload.length >= 4
      ? innerPayloadFirstU32Hex(reparsed.innerPayload)
      : null;
  const inner = reparsed.ok ? reparsed.innerPayload : null;
  const nibble = reparsed.ok ? reparsed.payloadTypeNibble : null;
  const reqRespHashes =
    inner != null &&
    (nibble === 0 || nibble === MESHCORE_PAYLOAD_TYPE_RESPONSE_NIBBLE) &&
    inner.length >= 2
      ? { dest: hexByte(inner[0]), src: hexByte(inner[1]) }
      : null;
  const grpTxtChannelHash =
    inner != null && nibble === MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE && inner.length >= 1
      ? hexByte(inner[0])
      : null;
  const grpTxtMac =
    inner != null && nibble === MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE && inner.length >= 3
      ? toHex(inner.subarray(1, 3))
      : null;
  const grpTxtCiphertextLen =
    inner != null && nibble === MESHCORE_PAYLOAD_TYPE_GRP_TXT_NIBBLE && inner.length >= 3
      ? inner.length - 3
      : null;
  const anonReqFields =
    inner != null && nibble === MESHCORE_PAYLOAD_TYPE_ANON_REQ_NIBBLE && inner.length >= 7
      ? {
          dest: hexByte(inner[0]),
          senderKeyPrefix: toHex(inner.subarray(1, 7)),
        }
      : null;
  const controlFields = (() => {
    if (inner == null || nibble !== MESHCORE_PAYLOAD_TYPE_CONTROL_NIBBLE || inner.length < 1) {
      return null;
    }
    const flags = inner[0];
    const subtype = (flags >> 4) & 0x0f;
    const subtypeName = subtype === 0x8 ? 'DISCOVER_REQ' : subtype === 0x9 ? 'DISCOVER_RESP' : null;
    const prefixOnly = subtype === 0x8 ? (flags & 0x01) === 1 : null;
    const nodeType = subtype === 0x9 ? flags & 0x0f : null;
    const snrRaw = subtype === 0x9 && inner.length >= 2 ? toSignedI8(inner[1]) : null;
    const tag = inner.length >= 6 ? readU32LEAt(inner, 2) : null;
    const since = subtype === 0x8 && inner.length >= 10 ? readU32LEAt(inner, 6) : null;
    const typeFilter = subtype === 0x8 && inner.length >= 2 ? inner[1] : null;
    const pubkeyBytes = subtype === 0x9 && inner.length > 6 ? Math.min(32, inner.length - 6) : null;
    const pubkeyPrefix =
      subtype === 0x9 && inner.length > 6
        ? toHex(inner.subarray(6, Math.min(inner.length, 12)))
        : null;
    return {
      flags,
      subtype,
      subtypeName,
      prefixOnly,
      typeFilter,
      nodeType,
      snrRaw,
      tag,
      since,
      pubkeyBytes,
      pubkeyPrefix,
    };
  })();
  return (
    <div className="text-2xs text-ink-400 mb-2 space-y-0.5">
      <p>
        <span className="text-muted">{t('rawPacketLog.routeLabel')}:</span>{' '}
        {p.routeTypeString ?? '—'}{' '}
        <span className="text-muted">{t('rawPacketLog.payloadLabel')}:</span>{' '}
        {p.payloadTypeString ?? '—'}
      </p>
      {p.transportScopeCode != null && p.transportReturnCode != null ? (
        <p>
          <span className="text-muted">{t('rawPacketLog.transportHeading')}:</span>{' '}
          <span title={t('rawPacketLog.transportScopeTooltip')}>
            {`scope=${p.transportScopeCode}`}
          </span>{' '}
          <span title={t('rawPacketLog.transportReturnTooltip')}>
            {`return=${p.transportReturnCode}`}
          </span>
          {regionMatchDisplay === true && (
            <span
              className="text-brand-green ml-1 inline-flex align-[-2px]"
              title={t('rawPacketLog.transportRegionMatch')}
            >
              <Check aria-hidden className="h-3.5 w-3.5" />
              <span className="sr-only">{t('rawPacketLog.transportRegionMatch')}</span>
            </span>
          )}
          {regionMatchDisplay === false && (
            <span
              className="ml-1 text-orange-400"
              title={t('rawPacketLog.transportRegionMismatch')}
            >
              ≠
            </span>
          )}
        </p>
      ) : (
        <p className="text-muted/90" title={t('rawPacketLog.transportCodesAbsentTooltip')}>
          {t('rawPacketLog.transportCodesAbsent', { route: p.routeTypeString ?? '—' })}
        </p>
      )}
      {p.messageFingerprintHex != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.crc32Fingerprint')}</span>{' '}
          {p.messageFingerprintHex}
        </p>
      )}
      {innerWords != null && (
        <p title={t('rawPacketLog.hashColumnTooltip')}>
          <span className="text-muted">{t('rawPacketLog.innerFirstU32Debug')}</span>{' '}
          {`BE 0x${innerWords.be} · LE 0x${innerWords.le}`}
        </p>
      )}
      {reqRespHashes != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.destHash')}</span> {reqRespHashes.dest}{' '}
          <span className="text-muted">{t('rawPacketLog.srcHash')}</span> {reqRespHashes.src}
        </p>
      )}
      {grpTxtChannelHash != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.channelHash')}</span> {grpTxtChannelHash}
        </p>
      )}
      {grpTxtMac != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.mac')}</span> {grpTxtMac}{' '}
          <span className="text-muted">{t('rawPacketLog.ciphertextBytes')}</span>{' '}
          {grpTxtCiphertextLen}
        </p>
      )}
      {anonReqFields != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.destHash')}</span> {anonReqFields.dest}{' '}
          <span className="text-muted">{t('rawPacketLog.senderKeyPrefix')}</span>{' '}
          {anonReqFields.senderKeyPrefix}
        </p>
      )}
      {controlFields != null && (
        <p>
          <span className="text-muted">{t('rawPacketLog.control')}</span>{' '}
          {`flags=0x${hexByte(controlFields.flags)} subtype=0x${controlFields.subtype.toString(16)}${controlFields.subtypeName != null ? `(${controlFields.subtypeName})` : ''}`}
          {controlFields.typeFilter != null
            ? ` type_filter=0x${hexByte(controlFields.typeFilter)}`
            : ''}
          {controlFields.prefixOnly != null
            ? ` prefix_only=${String(controlFields.prefixOnly)}`
            : ''}
          {controlFields.nodeType != null ? ` node_type=${controlFields.nodeType}` : ''}
          {controlFields.snrRaw != null ? ` snr=${(controlFields.snrRaw / 4).toFixed(2)}dB` : ''}
          {controlFields.tag != null
            ? ` tag=0x${controlFields.tag.toString(16).toUpperCase().padStart(8, '0')}`
            : ''}
          {controlFields.since != null ? ` since=${controlFields.since}` : ''}
          {controlFields.pubkeyBytes != null ? ` pubkey_bytes=${controlFields.pubkeyBytes}` : ''}
          {controlFields.pubkeyPrefix != null ? ` pubkey_prefix=${controlFields.pubkeyPrefix}` : ''}
        </p>
      )}
      {p.advertTimestampSec != null && p.advertTimestampSec > 0 && (
        <p>
          <span className="text-muted">{t('rawPacketLog.advertTs')}</span> {p.advertTimestampSec}
        </p>
      )}
      {(p.advertLat != null || p.advertLon != null) && (
        <p>
          <span className="text-muted">{t('rawPacketLog.advertLatLon')}</span>{' '}
          {p.advertLat != null ? p.advertLat.toFixed(5) : '?'},{' '}
          {p.advertLon != null ? p.advertLon.toFixed(5) : '?'}
        </p>
      )}
      <MeshcoreDecodedDetails raw={p.raw} />
    </div>
  );
}

function meshtasticTransportSourceKey(
  p: MeshtasticRawPacketEntry,
): 'rawPacketLog.filterChipLocal' | 'rawPacketLog.filterChipMqtt' | 'rawPacketLog.filterChipRf' {
  if (p.isLocal) return 'rawPacketLog.filterChipLocal';
  if (p.viaMqtt) return 'rawPacketLog.filterChipMqtt';
  return 'rawPacketLog.filterChipRf';
}

function MeshtasticExpandedDetails({ p }: { p: MeshtasticRawPacketEntry }) {
  const { t } = useTranslation();
  const parsed = parseMeshtasticRawPacketExpand(p.raw, { viaMqtt: p.viaMqtt });
  if (!parsed.ok) return null;

  const transportKey = meshtasticTransportSourceKey(p);
  const hopLine = p.viaMqtt ? (
    <p className="text-muted/90">{t('rawPacketLog.hopsAbsentMqtt')}</p>
  ) : parsed.hopsAway != null && parsed.hopStart != null && parsed.hopLimit != null ? (
    <p>{`hops=${parsed.hopsAway} (hopStart=${parsed.hopStart} hopLimit=${parsed.hopLimit})`}</p>
  ) : parsed.hopStart != null || parsed.hopLimit != null ? (
    <p>{`hopStart=${parsed.hopStart ?? '?'} hopLimit=${parsed.hopLimit ?? '?'}`}</p>
  ) : null;

  return (
    <div className="text-2xs text-ink-400 mb-2 space-y-0.5">
      <p>
        <span className="text-muted">{t('rawPacketLog.portLabel')}:</span> {p.portLabel}{' '}
        <span className="text-muted">{t('rawPacketLog.transportSourceLabel')}:</span>{' '}
        {t(transportKey)}
      </p>
      {hopLine}
      <p>{formatMeshtasticRawPacketExpandDebugLine(parsed)}</p>
    </div>
  );
}

function ReticulumExpandedDetails({
  p,
  getNodeLabel,
}: {
  p: ReticulumRawPacketEntry;
  getNodeLabel: (nodeId: number) => string;
}) {
  const { t } = useTranslation();
  const destinationLabel = formatReticulumDestinationLabel(p.destinationHash, getNodeLabel);
  return (
    <div className="text-2xs text-ink-400 mb-2 space-y-0.5">
      <p>
        <span className="text-muted">{t('rawPacketLog.reticulum.direction')}:</span>{' '}
        {p.direction.toUpperCase()}
        {' · '}
        <span className="text-muted">{t('rawPacketLog.reticulum.interface')}:</span>{' '}
        {p.interfaceName}
      </p>
      <p>
        <span className="text-muted">{t('rawPacketLog.reticulum.packetType')}:</span>{' '}
        {formatReticulumWireEnumLabel(p.packetType)}
        {' · '}
        <span className="text-muted">{t('rawPacketLog.reticulum.headerType')}:</span>{' '}
        {formatReticulumWireEnumLabel(p.headerType)}
      </p>
      {p.destinationHash ? (
        <p>
          <span className="text-muted">{t('rawPacketLog.reticulum.destination')}:</span>{' '}
          {destinationLabel ?? p.destinationHash.slice(0, 16)}
        </p>
      ) : null}
      {(p.rssi != null || p.snr != null) && (
        <p>
          {p.rssi != null ? `RSSI ${p.rssi.toFixed(1)}` : null}
          {p.rssi != null && p.snr != null ? ' · ' : null}
          {p.snr != null ? `SNR ${p.snr.toFixed(1)}` : null}
        </p>
      )}
    </div>
  );
}

function ReticulumRow({
  p,
  getNodeLabel,
}: {
  p: ReticulumRawPacketEntry;
  getNodeLabel: (nodeId: number) => string;
}) {
  const { t } = useTranslation();
  const typeLabel = formatReticulumWireEnumLabel(p.packetType);
  const dirLabel =
    p.direction === 'tx' ? t('rawPacketLog.reticulum.tx') : t('rawPacketLog.reticulum.rx');
  const destinationLabel = formatReticulumDestinationLabel(p.destinationHash, getNodeLabel);
  const relativeTime = formatRawPacketRelativeTime(p.ts, t);
  const absoluteTime = formatTs(p.ts);
  const directionTooltip =
    p.direction === 'tx'
      ? t('rawPacketLog.filterChipTxTooltip')
      : t('rawPacketLog.filterChipRxTooltip');
  return (
    <>
      <span
        className="text-muted text-2xs w-18 shrink-0 tabular-nums"
        title={t('rawPacketLog.timeRowTooltip', { relative: relativeTime, absolute: absoluteTime })}
      >
        {relativeTime}
      </span>
      <span
        className={`text-2xs w-9 shrink-0 rounded px-1 text-center ${
          p.direction === 'tx'
            ? 'bg-indigo-900/60 text-indigo-200'
            : 'bg-emerald-900/60 text-emerald-200'
        }`}
        title={directionTooltip}
      >
        {dirLabel}
      </span>
      <PacketTypeBadge
        label={typeLabel}
        className="bg-ink-700 text-ink-200 min-w-0 flex-1 truncate"
        tooltip={t('rawPacketLog.payloadTypeTooltip', { type: typeLabel })}
      />
      <span
        className="text-muted text-2xs min-w-0 flex-1 truncate"
        title={t('rawPacketLog.colDetailsTooltip')}
      >
        {p.interfaceName}
        {destinationLabel ? ` · ${destinationLabel}` : ''}
      </span>
      <span
        className="text-muted text-2xs w-22 shrink-0 text-right tabular-nums"
        title={
          p.snr != null && p.rssi != null
            ? t('rawPacketLog.snrRowTooltip', { snr: p.snr.toFixed(1), rssi: p.rssi })
            : t('rawPacketLog.colSnrTooltip')
        }
      >
        {p.snr != null ? p.snr.toFixed(1) : t('common.emDash')}
        {p.rssi != null ? ` / ${p.rssi}` : ''}
      </span>
    </>
  );
}

export interface MeshcoreProps {
  variant: 'meshcore';
  packets: RxPacketEntry[];
  onClear: () => void;
  getNodeLabel: (nodeId: number) => string;
  onNodeClick?: (nodeId: number) => void;
  onPing?: (nodeId: number) => Promise<boolean | undefined>;
  getNodeHwModel?: (nodeId: number) => string | undefined;
  pubKeyByNodeId?: ReadonlyMap<number, Uint8Array>;
  pathCandidates?: readonly NodeHashCandidate[];
  /** Configured flood-scope hashtag for transport code region match hints. */
  floodScopeHashtag?: string;
}

export interface MeshtasticProps {
  variant: 'meshtastic';
  packets: MeshtasticRawPacketEntry[];
  onClear: () => void;
  getNodeLabel: (nodeId: number) => string;
  onNodeClick?: (nodeId: number) => void;
}

export interface MeshcomProps {
  variant: 'meshcom';
  packets: MeshcomRawPacketEntry[];
  onClear: () => void;
  getNodeLabel: (nodeId: number) => string;
  onNodeClick?: (nodeId: number) => void;
}

export interface ReticulumProps {
  variant: 'reticulum';
  packets: ReticulumRawPacketEntry[];
  onClear: () => void;
  getNodeLabel: (nodeId: number) => string;
}

export type Props = MeshcoreProps | MeshtasticProps | MeshcomProps | ReticulumProps;

export default function RawPacketLogPanel(props: Props) {
  const { variant, packets, onClear, getNodeLabel } = props;
  const onNodeClick = variant === 'reticulum' ? undefined : props.onNodeClick;
  const onPing = variant === 'meshcore' ? props.onPing : undefined;
  const getNodeHwModel = variant === 'meshcore' ? props.getNodeHwModel : undefined;
  const pubKeyByNodeId = variant === 'meshcore' ? props.pubKeyByNodeId : undefined;
  const pathCandidates = variant === 'meshcore' ? props.pathCandidates : undefined;
  const floodScopeHashtag = variant === 'meshcore' ? props.floodScopeHashtag : undefined;
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const [activeChips, setActiveChips] = useState<Set<string>>(() => new Set());
  const [sort, setSort] = useState<RawPacketSortState>(DEFAULT_RAW_PACKET_SORT);
  const [expandedRowKey, setExpandedRowKey] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  /** Snapshot taken at pause time so ring-buffer eviction does not mutate the frozen view. */
  const [pausedPackets, setPausedPackets] = useState<Props['packets'] | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Sticky intent: user is reading latest packets and wants auto-follow on new traffic. */
  const isPinnedToBottomRef = useRef(true);
  const isPausedRef = useRef(false);
  isPausedRef.current = isPaused;
  const unreadStartIndexRef = useRef(-1);
  const anchorIndexRef = useRef(0);
  const prevFilteredLengthRef = useRef(0);
  const expandedRowKeyRef = useRef<string | null>(null);
  expandedRowKeyRef.current = expandedRowKey;

  const pendingWhilePaused = useMemo(() => {
    if (!isPaused || pausedPackets == null) return 0;
    if (packets.length > pausedPackets.length) {
      return packets.length - pausedPackets.length;
    }
    const snapLastTs = pausedPackets[pausedPackets.length - 1]?.ts;
    if (snapLastTs == null) return 0;
    let count = 0;
    for (let i = packets.length - 1; i >= 0; i--) {
      if (packets[i].ts <= snapLastTs) break;
      count++;
    }
    return count;
  }, [isPaused, pausedPackets, packets]);

  const toggleChip = useCallback((chip: string) => {
    setActiveChips((prev) => {
      const next = new Set(prev);
      if (next.has(chip)) next.delete(chip);
      else next.add(chip);
      return next;
    });
    setExpandedRowKey(null);
  }, []);

  const handleSortColumn = useCallback((column: RawPacketSortColumn) => {
    setSort((prev) => {
      if (prev.column === column) {
        const direction: RawPacketSortDirection = prev.direction === 'asc' ? 'desc' : 'asc';
        return { column, direction };
      }
      return { column, direction: column === 'time' ? 'asc' : 'desc' };
    });
  }, []);

  const meshcoreChipDefs = useMemo(
    () => [
      {
        id: 'ADVERT',
        label: t('rawPacketLog.filterChipAdvert'),
        tooltip: t('rawPacketLog.filterChipAdvertTooltip'),
      },
      {
        id: 'TXT_MSG',
        label: t('rawPacketLog.filterChipTxtMsg'),
        tooltip: t('rawPacketLog.filterChipTxtMsgTooltip'),
      },
      {
        id: 'GRP_TXT',
        label: t('rawPacketLog.filterChipGrpTxt'),
        tooltip: t('rawPacketLog.filterChipGrpTxtTooltip'),
      },
      {
        id: 'FLOOD',
        label: t('rawPacketLog.filterChipFlood'),
        tooltip: t('rawPacketLog.filterChipFloodTooltip'),
      },
      {
        id: 'DIRECT',
        label: t('rawPacketLog.filterChipDirect'),
        tooltip: t('rawPacketLog.filterChipDirectTooltip'),
      },
    ],
    [t],
  );

  const meshtasticChipDefs = useMemo(
    () => [
      {
        id: 'rf',
        label: t('rawPacketLog.filterChipRf'),
        tooltip: t('rawPacketLog.filterChipRfTooltip'),
      },
      {
        id: 'mqtt',
        label: t('rawPacketLog.filterChipMqtt'),
        tooltip: t('rawPacketLog.filterChipMqttTooltip'),
      },
      {
        id: 'local',
        label: t('rawPacketLog.filterChipLocal'),
        tooltip: t('rawPacketLog.filterChipLocalTooltip'),
      },
    ],
    [t],
  );

  const meshcomChipDefs = useMemo(
    () =>
      (['msg', 'pos', 'tele', 'ack'] as const).map((kind) => ({
        id: kind,
        label: t(`rawPacketLog.meshcomKind.${kind}`),
        tooltip: t(`rawPacketLog.meshcomKindTooltip.${kind}`),
      })),
    [t],
  );

  const reticulumChipDefs = useMemo(
    () => [
      {
        id: 'rx',
        label: t('rawPacketLog.filterChipRx'),
        tooltip: t('rawPacketLog.filterChipRxTooltip'),
      },
      {
        id: 'tx',
        label: t('rawPacketLog.filterChipTx'),
        tooltip: t('rawPacketLog.filterChipTxTooltip'),
      },
    ],
    [t],
  );

  const chipDefs =
    variant === 'meshcore'
      ? meshcoreChipDefs
      : variant === 'reticulum'
        ? reticulumChipDefs
        : variant === 'meshcom'
          ? meshcomChipDefs
          : meshtasticChipDefs;

  const matchesMeshcoreChips = useCallback(
    (p: RxPacketEntry) => {
      if (activeChips.size === 0) return true;
      for (const chip of activeChips) {
        if (chip === 'FLOOD' || chip === 'DIRECT') {
          if (p.routeTypeString === chip || p.routeTypeString === `TRANSPORT_${chip}`) return true;
        } else if (p.payloadTypeString === chip) {
          return true;
        }
      }
      return false;
    },
    [activeChips],
  );

  const matchesMeshtasticChips = useCallback(
    (p: MeshtasticRawPacketEntry) => {
      if (activeChips.size === 0) return true;
      for (const chip of activeChips) {
        if (chip === 'rf' && !p.viaMqtt && !p.isLocal) return true;
        if (chip === 'mqtt' && p.viaMqtt) return true;
        if (chip === 'local' && p.isLocal) return true;
      }
      return false;
    },
    [activeChips],
  );

  const matchesReticulumChips = useCallback(
    (p: ReticulumRawPacketEntry) => {
      if (activeChips.size === 0) return true;
      return activeChips.has(p.direction);
    },
    [activeChips],
  );

  const matchesMeshcomChips = useCallback(
    (p: MeshcomRawPacketEntry) => {
      if (activeChips.size === 0) return true;
      return activeChips.has(p.kind);
    },
    [activeChips],
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toUpperCase();
    const f = filter.trim().toLowerCase();

    if (variant === 'meshcore') {
      const list = isPaused && pausedPackets != null ? (pausedPackets as RxPacketEntry[]) : packets;
      let rows = list;
      if (filter.trim()) {
        rows = rows.filter(
          (p) =>
            (p.routeTypeString ?? '').includes(q) ||
            (p.payloadTypeString ?? '').includes(q) ||
            (p.messageFingerprintHex ?? '').toUpperCase().includes(q) ||
            (p.advertName ?? '').toUpperCase().includes(q) ||
            (p.transportScopeCode != null && String(p.transportScopeCode).includes(f)) ||
            (p.transportReturnCode != null && String(p.transportReturnCode).includes(f)) ||
            toHex(p.raw).includes(f) ||
            (p.fromNodeId != null &&
              meshcoreRawPacketSenderColumnText(p.fromNodeId, getNodeLabel)
                .toUpperCase()
                .includes(q)),
        );
      }
      if (activeChips.size > 0) {
        rows = rows.filter((p) => matchesMeshcoreChips(p));
      }
      return sortMeshcorePackets(rows, sort);
    }
    if (variant === 'reticulum') {
      const list =
        isPaused && pausedPackets != null ? (pausedPackets as ReticulumRawPacketEntry[]) : packets;
      let rows = list;
      if (filter.trim()) {
        rows = rows.filter((p) => {
          const destinationLabel = formatReticulumDestinationLabel(p.destinationHash, getNodeLabel);
          if (p.destinationHash) {
            registerReticulumDestinationHash(
              reticulumHashToNodeId(p.destinationHash),
              p.destinationHash,
            );
          }
          return (
            p.interfaceName.toLowerCase().includes(f) ||
            (p.packetType ?? '').toLowerCase().includes(f) ||
            (p.destinationHash ?? '').toLowerCase().includes(f) ||
            (destinationLabel ?? '').toLowerCase().includes(f) ||
            p.direction.includes(f) ||
            toHex(p.raw).includes(f)
          );
        });
      }
      if (activeChips.size > 0) {
        rows = rows.filter((p) => matchesReticulumChips(p));
      }
      return sortReticulumPackets(rows, sort);
    }
    if (variant === 'meshcom') {
      const list =
        isPaused && pausedPackets != null ? (pausedPackets as MeshcomRawPacketEntry[]) : packets;
      let rows = list;
      if (filter.trim()) {
        rows = rows.filter((p) => {
          const path = meshcomDigiPathLabel(p.originCallsign, p.digis);
          return (
            p.kind.toUpperCase().includes(q) ||
            p.transport.toUpperCase().includes(q) ||
            p.originCallsign.toUpperCase().includes(q) ||
            path.toUpperCase().includes(q) ||
            toHex(p.raw).includes(f) ||
            (p.fromNodeId != null && getNodeLabel(p.fromNodeId).toUpperCase().includes(q))
          );
        });
      }
      if (activeChips.size > 0) {
        rows = rows.filter((p) => matchesMeshcomChips(p));
      }
      return sortMeshcomPackets(rows, sort);
    }
    const list =
      isPaused && pausedPackets != null ? (pausedPackets as MeshtasticRawPacketEntry[]) : packets;
    let rows = list;
    if (filter.trim()) {
      rows = rows.filter(
        (p) =>
          (p.portLabel ?? '').includes(q) ||
          toHex(p.raw).includes(f) ||
          (p.viaMqtt && 'mqtt'.includes(f)) ||
          (p.isLocal && 'local'.includes(f)) ||
          (p.fromNodeId != null && getNodeLabel(p.fromNodeId).toUpperCase().includes(q)),
      );
    }
    if (activeChips.size > 0) {
      rows = rows.filter((p) => matchesMeshtasticChips(p));
    }
    return sortMeshtasticPackets(rows, sort);
  }, [
    packets,
    pausedPackets,
    isPaused,
    filter,
    variant,
    getNodeLabel,
    activeChips,
    sort,
    matchesMeshcomChips,
    matchesMeshcoreChips,
    matchesMeshtasticChips,
    matchesReticulumChips,
  ]);

  const filteredRowKeys = useMemo(() => buildRawPacketVirtualizerKeys(filtered), [filtered]);

  const expandedIndex = useMemo(() => {
    if (!expandedRowKey) return -1;
    return filteredRowKeys.indexOf(expandedRowKey);
  }, [filteredRowKeys, expandedRowKey]);

  const getScrollElement = useCallback(() => scrollRef.current, []);
  const estimateSize = useCallback(
    (index: number) => (index === expandedIndex ? 200 : 36),
    [expandedIndex],
  );
  const measureElement = useMemo(
    () => createStableChatMeasureElement(estimateSize),
    [estimateSize],
  );

  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement,
    estimateSize,
    measureElement,
    overscan: 12,
    anchorTo: 'end',
    followOnAppend: !isPaused,
    scrollEndThreshold: VIRTUALIZER_SCROLL_END_THRESHOLD,
    getItemKey: (index) => filteredRowKeys[index] ?? `raw-slot-${index}`,
  });

  useEffect(() => {
    pruneVirtualizerItemSizeCache(virtualizer, filteredRowKeys);
  }, [virtualizer, filteredRowKeys]);

  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, instance) => {
    if (isPausedRef.current || expandedRowKeyRef.current) return false;
    return createChatScrollAdjustPredicate({
      unreadStartIndexRef,
      isPinnedToBottomRef,
    })(item, delta, instance);
  };

  const onScroll = useCallback(() => {
    const items = virtualizerRef.current.getVirtualItems();
    if (items.length > 0) {
      anchorIndexRef.current = items[0].index;
    }
    const atEnd = virtualizerRef.current.isAtEnd(VIRTUALIZER_SCROLL_END_THRESHOLD);
    if (!isPaused) {
      isPinnedToBottomRef.current = atEnd;
    }
    setShowScrollButton(!atEnd && !isPaused);
  }, [isPaused]);

  const unpinScroll = useCallback(() => {
    isPinnedToBottomRef.current = false;
    setShowScrollButton(true);
  }, []);

  const scrollToLatest = useCallback(() => {
    isPinnedToBottomRef.current = true;
    virtualizerRef.current.scrollToEnd();
    setShowScrollButton(false);
  }, []);

  const togglePause = useCallback(() => {
    if (isPaused) {
      setIsPaused(false);
      setPausedPackets(null);
      isPinnedToBottomRef.current = true;
      requestAnimationFrame(() => {
        virtualizerRef.current.scrollToEnd();
        setShowScrollButton(false);
      });
      return;
    }
    setPausedPackets(packets.slice());
    setIsPaused(true);
    isPinnedToBottomRef.current = false;
    requestAnimationFrame(() => {
      virtualizerRef.current.scrollToIndex(anchorIndexRef.current, { align: 'start' });
    });
  }, [isPaused, packets]);

  useLayoutEffect(() => {
    requestAnimationFrame(() => {
      if (!scrollRef.current) return;
      const atEnd = virtualizerRef.current.isAtEnd(VIRTUALIZER_SCROLL_END_THRESHOLD);
      if (!isPaused) {
        isPinnedToBottomRef.current = atEnd;
      }
      setShowScrollButton(!atEnd && !isPaused);
    });
  }, [isPaused]);

  // Follow latest when pinned; preserve anchor row when user scrolled up to inspect history.
  useEffect(() => {
    if (isPaused || expandedRowKey) return;
    const prevLen = prevFilteredLengthRef.current;
    prevFilteredLengthRef.current = filtered.length;
    if (filtered.length <= prevLen) return;

    if (isPinnedToBottomRef.current) {
      virtualizerRef.current.scrollToEnd();
      return;
    }

    virtualizerRef.current.scrollToIndex(anchorIndexRef.current, { align: 'start' });
  }, [filtered.length, isPaused, expandedRowKey]);

  const handleClear = useCallback(() => {
    setExpandedRowKey(null);
    setIsPaused(false);
    setPausedPackets(null);
    onClear();
  }, [onClear]);

  // Charts follow the visible table: paused snapshot + active filters, not the live unfiltered feed.
  const insightPackets = useMemo(
    () =>
      filtered.map((p) => {
        if (variant === 'meshcore') {
          const row = p as RxPacketEntry;
          return { t: row.ts, snr: row.snr, rssi: row.rssi, hops: row.hopCount };
        }
        const row = p as {
          ts: number;
          snr?: number;
          rssi?: number;
          hopsAway?: number;
          hops?: number;
        };
        return {
          t: row.ts,
          snr: row.snr,
          rssi: row.rssi,
          hops: row.hopsAway ?? row.hops,
        };
      }),
    [filtered, variant],
  );

  return (
    <ListWithInsights
      insights={<PacketLogInsights packets={insightPackets} />}
      list={
        <div data-panel-anchor="Sniffer" className="flex h-full min-h-0 flex-col">
          {variant === 'meshcore' ? (
            <p className="text-muted text-2xs border-ink-700 shrink-0 border-b px-3 py-1.5 leading-snug">
              {t('rawPacketLog.transportLegendHint')}
            </p>
          ) : variant === 'reticulum' ? (
            <p className="text-muted text-2xs border-ink-700 shrink-0 border-b px-3 py-1.5 leading-snug">
              {t('rawPacketLog.reticulum.legendHint')}
            </p>
          ) : variant === 'meshcom' ? (
            <p className="text-muted text-2xs border-ink-700 shrink-0 border-b px-3 py-1.5 leading-snug">
              {t('rawPacketLog.meshcomLegendHint')}
            </p>
          ) : (
            <p className="text-muted text-2xs border-ink-700 shrink-0 border-b px-3 py-1.5 leading-snug">
              {t('rawPacketLog.meshtasticLegendHint')}
            </p>
          )}
          {variant === 'reticulum' ? null : (
            <TopTalkersCard
              variant={variant}
              packets={packets}
              getNodeLabel={(key) => {
                const numeric = Number(key);
                return Number.isFinite(numeric) && String(numeric) === key
                  ? getNodeLabel(numeric)
                  : key;
              }}
            />
          )}
          <div className="border-ink-700 flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <input
              type="search"
              placeholder={t('rawPacketLog.filterPlaceholder')}
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setExpandedRowKey(null);
              }}
              aria-label={t('rawPacketLog.filterPackets')}
              className={`${INPUT_BOX_SM_CLASS} min-w-0 flex-1 font-mono`}
            />
            <span className="text-muted text-2xs shrink-0">{filtered.length}</span>
            {isPaused && pendingWhilePaused > 0 ? (
              <span className="text-2xs shrink-0 text-orange-300/90">
                {t('rawPacketLog.pausedPending', { count: pendingWhilePaused })}
              </span>
            ) : null}
            <button
              type="button"
              onClick={togglePause}
              disabled={packets.length === 0}
              aria-pressed={isPaused}
              aria-label={
                isPaused ? t('rawPacketLog.resumeCapture') : t('rawPacketLog.pauseCapture')
              }
              className={`shrink-0 rounded border px-2 py-1 text-xs ${
                isPaused
                  ? 'border-orange-600/70 bg-orange-950/50 text-orange-200 hover:bg-orange-900/50'
                  : 'border-ink-600 bg-ink-800 text-ink-300 hover:bg-ink-700'
              } disabled:opacity-40`}
            >
              {isPaused
                ? pendingWhilePaused > 0
                  ? t('rawPacketLog.resumeCaptureWithCount', { count: pendingWhilePaused })
                  : t('rawPacketLog.resumeCapture')
                : t('rawPacketLog.pauseCapture')}
            </button>
            <button
              type="button"
              onClick={handleClear}
              disabled={packets.length === 0}
              aria-label={t('rawPacketLog.clearPacketLog')}
              className="border-ink-600 bg-ink-800 text-ink-300 hover:bg-ink-700 shrink-0 rounded border px-2 py-1 text-xs disabled:opacity-40"
            >
              {t('common.clear')}
            </button>
            <ListInsightsToggle />
            <DocsSiteLink href={DIAGNOSTICS_SNIFFER_DOCS_URL} />
          </div>

          <div className="border-ink-700/80 flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5">
            {chipDefs.map((chip) => (
              <FilterChip
                key={chip.id}
                label={chip.label}
                tooltip={chip.tooltip}
                active={activeChips.has(chip.id)}
                onToggle={() => {
                  toggleChip(chip.id);
                }}
              />
            ))}
          </div>

          {packets.length > 0 && filtered.length > 0 ? (
            <div className="text-muted text-2xs border-ink-700/80 flex shrink-0 items-center gap-2 border-b px-3 py-1 font-medium">
              <span
                className="w-14 shrink-0"
                title={t('rawPacketLog.colActionsTooltip')}
                aria-hidden
              />
              <SortableColumnHeader
                label={t('rawPacketLog.colTime')}
                column="time"
                sort={sort}
                onSort={handleSortColumn}
                className="w-18 shrink-0 text-left"
                tooltip={t('rawPacketLog.colTimeTooltip')}
              />
              {variant === 'meshcore' ? (
                <>
                  <SortableColumnHeader
                    label={t('rawPacketLog.colHb')}
                    column="hops"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-8 shrink-0 text-center"
                    tooltip={t('rawPacketLog.colHbTooltip')}
                  />
                  <SortableColumnHeader
                    label={t('rawPacketLog.colType')}
                    column="type"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-18 shrink-0"
                    tooltip={t('rawPacketLog.colTypeTooltip')}
                  />
                  <span className="min-w-[8rem] flex-1">
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.colPath')}
                      tooltip={t('rawPacketLog.colPathTooltip')}
                    />
                  </span>
                  <span className={`${RAW_PACKET_NAME_COL} shrink-0`}>
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.colDetails')}
                      tooltip={t('rawPacketLog.colDetailsTooltip')}
                    />
                  </span>
                </>
              ) : variant === 'meshcom' ? (
                <>
                  <SortableColumnHeader
                    label={t('rawPacketLog.colHb')}
                    column="hops"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-8 shrink-0 text-center"
                    tooltip={t('rawPacketLog.colHbTooltip')}
                  />
                  <SortableColumnHeader
                    label={t('rawPacketLog.colType')}
                    column="type"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-16 shrink-0"
                    tooltip={t('rawPacketLog.colTypeTooltip')}
                  />
                  <span className="w-16 shrink-0">
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.meshcomTransportColumn')}
                      tooltip={t('rawPacketLog.meshcomTransportColumnTooltip')}
                    />
                  </span>
                  <span className="min-w-[6rem] flex-1">
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.colPath')}
                      tooltip={t('rawPacketLog.meshcomPathColumnTooltip')}
                    />
                  </span>
                  <span className={`${RAW_PACKET_NAME_COL} shrink-0`}>
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.colDetails')}
                      tooltip={t('rawPacketLog.colDetailsTooltip')}
                    />
                  </span>
                </>
              ) : variant === 'meshtastic' ? (
                <>
                  <span className={`${RAW_PACKET_NAME_COL} shrink-0`}>
                    <ColumnHeaderLabel
                      label={t('rawPacketLog.colDetails')}
                      tooltip={t('rawPacketLog.colDetailsTooltip')}
                    />
                  </span>
                  <SortableColumnHeader
                    label={t('rawPacketLog.colType')}
                    column="type"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-25 shrink-0"
                    tooltip={t('rawPacketLog.colTypeTooltip')}
                  />
                  <SortableColumnHeader
                    label={t('rawPacketLog.colHb')}
                    column="hops"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="w-8 shrink-0 text-center"
                    tooltip={t('rawPacketLog.colHbTooltip')}
                  />
                </>
              ) : (
                <>
                  <ColumnHeaderLabel
                    label={t('rawPacketLog.reticulum.direction')}
                    tooltip={t('rawPacketLog.colDirectionTooltip')}
                  />
                  <SortableColumnHeader
                    label={t('rawPacketLog.colType')}
                    column="type"
                    sort={sort}
                    onSort={handleSortColumn}
                    className="min-w-0 flex-1"
                    tooltip={t('rawPacketLog.colTypeTooltip')}
                  />
                </>
              )}
              <SortableColumnHeader
                label={t('rawPacketLog.colSnr')}
                column="snr"
                sort={sort}
                onSort={handleSortColumn}
                className="w-22 shrink-0 text-right"
                tooltip={t('rawPacketLog.colSnrTooltip')}
              />
            </div>
          ) : null}

          {packets.length === 0 ? (
            <div className="text-muted flex flex-1 items-center justify-center text-xs">
              {t('rawPacketLog.emptyWaiting')}
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-muted flex flex-1 items-center justify-center text-xs">
              {t('rawPacketLog.noPacketsMatchFilter')}
            </div>
          ) : (
            <div className="relative min-h-0 flex-1">
              <div
                ref={scrollRef}
                onScroll={onScroll}
                onPointerDown={unpinScroll}
                onWheel={unpinScroll}
                className="text-label text-ink-300 h-full overflow-auto overscroll-contain font-mono [overflow-anchor:none]"
                role="log"
                aria-live={isPaused ? 'off' : 'polite'}
                aria-relevant="additions"
              >
                <div
                  className="relative w-full"
                  style={{ height: `${virtualizer.getTotalSize()}px` }}
                >
                  {virtualizer.getVirtualItems().map((vi) => {
                    const rowKey = filteredRowKeys[vi.index] ?? null;
                    const isExpanded = rowKey != null && rowKey === expandedRowKey;
                    const hexRaw =
                      variant === 'meshcore'
                        ? toHex((filtered as RxPacketEntry[])[vi.index].raw)
                        : variant === 'reticulum'
                          ? toHex((filtered as ReticulumRawPacketEntry[])[vi.index].raw)
                          : variant === 'meshcom'
                            ? toHex((filtered as MeshcomRawPacketEntry[])[vi.index].raw)
                            : toHex((filtered as MeshtasticRawPacketEntry[])[vi.index].raw);
                    const byteLen =
                      variant === 'meshcore'
                        ? (filtered as RxPacketEntry[])[vi.index].raw.length
                        : variant === 'reticulum'
                          ? (filtered as ReticulumRawPacketEntry[])[vi.index].raw.length
                          : variant === 'meshcom'
                            ? (filtered as MeshcomRawPacketEntry[])[vi.index].raw.length
                            : (filtered as MeshtasticRawPacketEntry[])[vi.index].raw.length;

                    const toggleExpand = () => {
                      if (!isExpanded && rowKey) {
                        isPinnedToBottomRef.current = false;
                      }
                      setExpandedRowKey(isExpanded || !rowKey ? null : rowKey);
                    };

                    const meshcoreRow =
                      variant === 'meshcore' ? (filtered as RxPacketEntry[])[vi.index] : null;

                    return (
                      <div
                        key={vi.key}
                        data-index={vi.index}
                        ref={virtualizer.measureElement}
                        className={`border-ink-800 absolute top-0 left-0 w-full border-b ${
                          variant === 'meshcore'
                            ? `border-l-2 ${meshcoreRouteBarClass(meshcoreRow?.routeTypeString ?? null)}`
                            : ''
                        }`}
                        title={
                          variant === 'meshcore'
                            ? meshcoreRouteBarTooltip(meshcoreRow?.routeTypeString ?? null, t)
                            : undefined
                        }
                        style={{ transform: `translateY(${vi.start}px)` }}
                      >
                        <div className="flex w-full items-start">
                          <div className="flex w-14 shrink-0 items-center justify-end gap-0.5 py-1.5 pr-1">
                            {variant === 'meshcore' &&
                            onPing &&
                            (filtered as RxPacketEntry[])[vi.index]?.fromNodeId != null ? (
                              <button
                                type="button"
                                className="hover:bg-ink-700 rounded p-0.5 text-indigo-300/80 hover:text-indigo-200"
                                aria-label={t('rawPacketLog.pingTraceNode', {
                                  name: meshcoreRawPacketSenderColumnText(
                                    (filtered as RxPacketEntry[])[vi.index].fromNodeId!,
                                    getNodeLabel,
                                  ),
                                })}
                                title={t('rawPacketLog.pingTraceNodeTooltip', {
                                  name: meshcoreRawPacketSenderColumnText(
                                    (filtered as RxPacketEntry[])[vi.index].fromNodeId!,
                                    getNodeLabel,
                                  ),
                                })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nodeId = (filtered as RxPacketEntry[])[vi.index].fromNodeId;
                                  if (nodeId != null) void onPing(nodeId);
                                }}
                              >
                                <Play aria-hidden className="h-3 w-3" size={12} />
                              </button>
                            ) : null}
                            {onNodeClick &&
                            (variant === 'meshcore' ||
                              variant === 'meshtastic' ||
                              variant === 'meshcom') &&
                            (
                              filtered as
                                | RxPacketEntry[]
                                | MeshtasticRawPacketEntry[]
                                | MeshcomRawPacketEntry[]
                            )[vi.index]?.fromNodeId != null ? (
                              <button
                                type="button"
                                className="text-ink-400 hover:bg-ink-700 hover:text-ink-200 rounded p-0.5"
                                aria-label={t('rawPacketLog.jumpToNode', {
                                  name: getNodeLabel(
                                    (
                                      filtered as
                                        | RxPacketEntry[]
                                        | MeshtasticRawPacketEntry[]
                                        | MeshcomRawPacketEntry[]
                                    )[vi.index].fromNodeId!,
                                  ),
                                })}
                                title={t('rawPacketLog.jumpToNodeTooltip', {
                                  name: getNodeLabel(
                                    (
                                      filtered as
                                        | RxPacketEntry[]
                                        | MeshtasticRawPacketEntry[]
                                        | MeshcomRawPacketEntry[]
                                    )[vi.index].fromNodeId!,
                                  ),
                                })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const nodeId = (
                                    filtered as
                                      | RxPacketEntry[]
                                      | MeshtasticRawPacketEntry[]
                                      | MeshcomRawPacketEntry[]
                                  )[vi.index].fromNodeId;
                                  if (nodeId != null) onNodeClick(nodeId);
                                }}
                              >
                                <ArrowUp aria-hidden className="h-3 w-3" size={12} />
                              </button>
                            ) : null}
                          </div>
                          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- row expands hex on click; node name uses inner button + stopPropagation */}
                          <div
                            className="hover:bg-ink-800/60 flex min-w-0 flex-1 cursor-pointer items-start gap-2 px-2 py-1.5 text-left"
                            onClick={toggleExpand}
                          >
                            {variant === 'meshcore' ? (
                              <MeshcoreRow
                                p={(filtered as RxPacketEntry[])[vi.index]}
                                getNodeLabel={getNodeLabel}
                                getNodeHwModel={getNodeHwModel}
                                pubKeyByNodeId={pubKeyByNodeId}
                                pathCandidates={pathCandidates}
                                onNodeClick={onNodeClick}
                              />
                            ) : variant === 'reticulum' ? (
                              <ReticulumRow
                                p={(filtered as ReticulumRawPacketEntry[])[vi.index]}
                                getNodeLabel={getNodeLabel}
                              />
                            ) : variant === 'meshcom' ? (
                              <MeshcomRow
                                p={(filtered as MeshcomRawPacketEntry[])[vi.index]}
                                getNodeLabel={getNodeLabel}
                                onNodeClick={onNodeClick}
                              />
                            ) : (
                              <MeshtasticRow
                                p={(filtered as MeshtasticRawPacketEntry[])[vi.index]}
                                getNodeLabel={getNodeLabel}
                                onNodeClick={onNodeClick}
                              />
                            )}
                          </div>
                          <span
                            className="text-muted text-2xs shrink-0 px-3 py-1.5"
                            title={t('rawPacketLog.byteLengthTooltip', { bytes: byteLen })}
                          >
                            {byteLen}B
                          </span>
                        </div>
                        {isExpanded && (
                          <div className="bg-ink-900/60 px-3 pb-2">
                            {variant === 'meshcore' && (
                              <MeshcoreExpandedDetails
                                p={(filtered as RxPacketEntry[])[vi.index]}
                                floodScopeHashtag={floodScopeHashtag}
                              />
                            )}
                            {variant === 'meshtastic' && (
                              <MeshtasticExpandedDetails
                                p={(filtered as MeshtasticRawPacketEntry[])[vi.index]}
                              />
                            )}
                            {variant === 'reticulum' && (
                              <ReticulumExpandedDetails
                                p={(filtered as ReticulumRawPacketEntry[])[vi.index]}
                                getNodeLabel={getNodeLabel}
                              />
                            )}
                            <p className="text-muted text-2xs mb-1">
                              {t('rawPacketLog.rawHexLabel', { bytes: byteLen })}
                            </p>
                            <p className="text-2xs text-ink-400 break-all">{hexRaw}</p>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              {showScrollButton && !isPaused ? (
                <button
                  type="button"
                  onClick={scrollToLatest}
                  className="bg-secondary-dark shadow-level-3 border-ink-600 text-ink-300 hover:bg-ink-600 absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all"
                >
                  <ArrowDown aria-hidden className="h-3.5 w-3.5" size={14} />
                  {t('rawPacketLog.jumpToLatest')}
                </button>
              ) : null}
            </div>
          )}
        </div>
      }
    />
  );
}

function MeshcoreRow({
  p,
  getNodeLabel,
  getNodeHwModel,
  pubKeyByNodeId,
  pathCandidates,
  onNodeClick,
}: {
  p: RxPacketEntry;
  getNodeLabel: (nodeId: number) => string;
  getNodeHwModel?: (nodeId: number) => string | undefined;
  pubKeyByNodeId?: ReadonlyMap<number, Uint8Array>;
  pathCandidates?: readonly NodeHashCandidate[];
  onNodeClick?: (nodeId: number) => void;
}) {
  const { t } = useTranslation();
  const routeLabel =
    p.routeTypeString != null ? (ROUTE_LABEL[p.routeTypeString] ?? p.routeTypeString) : '?';
  const payloadLabel = p.payloadTypeString ?? '?';
  const senderLine =
    p.fromNodeId != null ? meshcoreRawPacketSenderColumnText(p.fromNodeId, getNodeLabel) : null;
  const hwModel = p.fromNodeId != null ? getNodeHwModel?.(p.fromNodeId) : undefined;
  const deviceTooltip = meshcoreDeviceTypeTooltip(hwModel, t);
  const relativeTime = formatRawPacketRelativeTime(p.ts, t);
  const absoluteTime = formatTs(p.ts);
  const name =
    p.fromNodeId != null ? (
      onNodeClick ? (
        <div className={`${RAW_PACKET_NAME_COL} flex min-w-0 items-center gap-1`}>
          <MeshcoreNodeTypeIcon hwModel={hwModel} tooltip={deviceTooltip} />
          <button
            type="button"
            className="block w-full min-w-0 truncate text-left text-cyan-200/90 underline-offset-2 hover:underline"
            title={senderLine ?? undefined}
            aria-label={t('rawPacketLog.openNodeDetails', { name: senderLine ?? p.fromNodeId })}
            onClick={(e) => {
              e.stopPropagation();
              onNodeClick(p.fromNodeId!);
            }}
          >
            {senderLine}
          </button>
        </div>
      ) : (
        <span
          className={`${RAW_PACKET_NAME_COL} flex min-w-0 items-center gap-1 truncate text-cyan-200/90`}
          title={senderLine ?? undefined}
        >
          <MeshcoreNodeTypeIcon hwModel={hwModel} tooltip={deviceTooltip} />
          {senderLine}
        </span>
      )
    ) : (
      <span className="text-muted shrink-0">{t('common.emDash')}</span>
    );
  return (
    <>
      <span
        className="text-muted text-2xs w-18 shrink-0 tabular-nums"
        title={t('rawPacketLog.timeRowTooltip', { relative: relativeTime, absolute: absoluteTime })}
      >
        {relativeTime}
      </span>
      <span
        className="text-2xs text-ink-300 w-8 shrink-0 text-center tabular-nums"
        title={
          p.hopCount > 0
            ? t('rawPacketLog.hbRowTooltip', { count: p.hopCount })
            : t('rawPacketLog.hbRowAbsentTooltip')
        }
      >
        {p.hopCount > 0 ? p.hopCount : t('common.emDash')}
      </span>
      <PacketTypeBadge
        label={payloadLabel}
        className={meshcorePayloadBadgeClass(payloadLabel)}
        tooltip={t('rawPacketLog.payloadTypeTooltip', { type: payloadLabel })}
      />
      <span
        className={`text-2xs hidden w-13 shrink-0 rounded px-1 font-semibold sm:inline ${
          p.routeTypeString === 'FLOOD' || p.routeTypeString === 'TRANSPORT_FLOOD'
            ? 'bg-indigo-900/50 text-indigo-300'
            : p.routeTypeString === 'DIRECT' || p.routeTypeString === 'TRANSPORT_DIRECT'
              ? 'bg-green-900/50 text-green-300'
              : 'bg-ink-700 text-ink-400'
        }`}
        title={t('rawPacketLog.routeBadgeTooltip', { route: routeLabel })}
      >
        {routeLabel}
      </span>
      <RawPacketPathChain
        pathBytes={p.pathBytes}
        hashSizeBytes={p.pathHashSizeBytes}
        getNodeLabel={getNodeLabel}
        pubKeyByNodeId={pubKeyByNodeId}
        pathCandidates={pathCandidates}
        className="min-w-[6rem] flex-1"
      />
      {name}
      <span
        className="text-muted text-2xs w-22 shrink-0 text-right tabular-nums"
        title={t('rawPacketLog.snrRowTooltip', { snr: p.snr.toFixed(1), rssi: p.rssi })}
      >
        {p.snr.toFixed(1)} / {p.rssi}
      </span>
    </>
  );
}

function MeshcomRow({
  p,
  getNodeLabel,
  onNodeClick,
}: {
  p: MeshcomRawPacketEntry;
  getNodeLabel: (nodeId: number) => string;
  onNodeClick?: (nodeId: number) => void;
}) {
  const { t } = useTranslation();
  const relativeTime = formatRawPacketRelativeTime(p.ts, t);
  const absoluteTime = formatTs(p.ts);
  const senderLabel =
    p.fromNodeId != null ? getNodeLabel(p.fromNodeId) : p.originCallsign || t('common.emDash');
  const pathLabel = meshcomDigiPathLabel(p.originCallsign, p.digis);
  const kindLabel = t(`rawPacketLog.meshcomKind.${p.kind}`);
  const transportLabel = t(`rawPacketLog.meshcomTransport.${p.transport}`);
  const transportTooltip = p.viaServer
    ? t('rawPacketLog.meshcomTransport.serverTooltip')
    : t(`rawPacketLog.meshcomTransportTooltip.${p.transport}`);
  const snrText =
    p.snr != null && p.rssi != null
      ? `${p.snr.toFixed(1)} / ${p.rssi}`
      : p.snr != null
        ? p.snr.toFixed(1)
        : p.rssi != null
          ? `${t('common.emDash')} / ${p.rssi}`
          : t('common.emDash');
  const name =
    p.fromNodeId != null && onNodeClick ? (
      <div className={RAW_PACKET_NAME_COL}>
        <button
          type="button"
          className="block w-full min-w-0 truncate text-left text-cyan-200/90 underline-offset-2 hover:underline"
          title={senderLabel}
          aria-label={t('rawPacketLog.openNodeDetails', { name: senderLabel })}
          onClick={(e) => {
            e.stopPropagation();
            onNodeClick(p.fromNodeId!);
          }}
        >
          {senderLabel}
        </button>
      </div>
    ) : (
      <span className={`${RAW_PACKET_NAME_COL} truncate text-cyan-200/90`} title={senderLabel}>
        {senderLabel}
      </span>
    );
  return (
    <>
      <span
        className="text-muted text-2xs w-18 shrink-0 tabular-nums"
        title={t('rawPacketLog.timeRowTooltip', { relative: relativeTime, absolute: absoluteTime })}
      >
        {relativeTime}
      </span>
      <span
        className="text-2xs text-ink-300 w-8 shrink-0 text-center tabular-nums"
        title={t('rawPacketLog.hbRowTooltip', { count: p.hopsAway })}
      >
        {String(p.hopsAway)}
      </span>
      <PacketTypeBadge
        label={kindLabel}
        className={meshcomKindBadgeClass(p.kind)}
        tooltip={t(`rawPacketLog.meshcomKindTooltip.${p.kind}`)}
      />
      <PacketTypeBadge
        label={transportLabel}
        className="bg-ink-700 text-ink-200 w-16 shrink-0"
        tooltip={transportTooltip}
      />
      <span
        className="text-muted text-2xs min-w-[6rem] flex-1 truncate"
        title={pathLabel || t('rawPacketLog.meshcomPathEmpty')}
      >
        {pathLabel || t('common.emDash')}
      </span>
      {name}
      <span
        className="text-muted text-2xs w-22 shrink-0 text-right tabular-nums"
        title={
          p.snr != null && p.rssi != null
            ? t('rawPacketLog.snrRowTooltip', { snr: p.snr.toFixed(1), rssi: p.rssi })
            : t('rawPacketLog.colSnrTooltip')
        }
      >
        {snrText}
      </span>
    </>
  );
}

function MeshtasticRow({
  p,
  getNodeLabel,
  onNodeClick,
}: {
  p: MeshtasticRawPacketEntry;
  getNodeLabel: (nodeId: number) => string;
  onNodeClick?: (nodeId: number) => void;
}) {
  const { t } = useTranslation();
  const label = p.fromNodeId != null ? getNodeLabel(p.fromNodeId) : null;
  const relativeTime = formatRawPacketRelativeTime(p.ts, t);
  const absoluteTime = formatTs(p.ts);
  const transportLabel = t(meshtasticTransportSourceKey(p));
  const transportTooltip = p.isLocal
    ? t('rawPacketLog.transportBadgeLocalTooltip')
    : p.viaMqtt
      ? t('rawPacketLog.transportBadgeMqttTooltip')
      : t('rawPacketLog.transportBadgeRfTooltip');
  const hopsDisplay =
    p.hopsAway != null && !p.viaMqtt
      ? String(p.hopsAway)
      : p.viaMqtt
        ? t('common.emDash')
        : t('rawPacketLog.meshtasticHopsAbsent');
  const name =
    p.fromNodeId != null ? (
      onNodeClick ? (
        <div className={RAW_PACKET_NAME_COL}>
          <button
            type="button"
            className="block w-full min-w-0 truncate text-left text-cyan-200/90 underline-offset-2 hover:underline"
            title={label ?? undefined}
            aria-label={t('rawPacketLog.openNodeDetails', { name: label ?? p.fromNodeId })}
            onClick={(e) => {
              e.stopPropagation();
              onNodeClick(p.fromNodeId!);
            }}
          >
            {label}
          </button>
        </div>
      ) : (
        <span
          className={`${RAW_PACKET_NAME_COL} truncate text-cyan-200/90`}
          title={label ?? undefined}
        >
          {label}
        </span>
      )
    ) : (
      <span className="text-muted shrink-0">{t('common.emDash')}</span>
    );
  return (
    <>
      <span
        className="text-muted text-2xs w-18 shrink-0 tabular-nums"
        title={t('rawPacketLog.timeRowTooltip', { relative: relativeTime, absolute: absoluteTime })}
      >
        {relativeTime}
      </span>
      {name}
      <PacketTypeBadge
        label={p.portLabel}
        className={meshtasticPortBadgeClass(p.portLabel)}
        tooltip={t('rawPacketLog.portLabelTooltip', { port: p.portLabel })}
      />
      <span
        className={`text-2xs w-13 shrink-0 rounded px-1 text-center font-semibold ${
          p.isLocal
            ? 'bg-indigo-900/50 text-indigo-300'
            : p.viaMqtt
              ? 'bg-purple-900/50 text-purple-200'
              : 'bg-ink-700 text-ink-200'
        }`}
        title={transportTooltip}
      >
        {transportLabel}
      </span>
      <span
        className="text-2xs text-ink-300 w-8 shrink-0 text-center tabular-nums"
        title={
          p.hopsAway != null && !p.viaMqtt
            ? t('rawPacketLog.hbRowTooltip', { count: p.hopsAway })
            : p.viaMqtt
              ? t('rawPacketLog.hbMqttAbsentTooltip')
              : t('rawPacketLog.hbRowAbsentTooltip')
        }
      >
        {hopsDisplay}
      </span>
      <span
        className="text-muted text-2xs min-w-0 flex-1 text-right tabular-nums"
        title={t('rawPacketLog.snrRowTooltip', { snr: p.snr.toFixed(1), rssi: p.rssi })}
      >
        {p.snr.toFixed(1)} / {p.rssi}
      </span>
    </>
  );
}
