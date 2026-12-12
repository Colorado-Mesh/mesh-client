import { Copy, KeyRound, PARENT_HOVER_ATTR, Star, TriangleAlert, X } from 'lucide-react-motion';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';

import {
  isMeshcoreDmExcludedHwModel,
  MESHCORE_CHAT_STUB_ID_MAX,
  MESHCORE_CHAT_STUB_ID_MIN,
  meshcoreReportedMaxContactsIsProtocolCeiling,
} from '../lib/meshcoreUtils';
import type { MeshProtocol } from '../lib/types';
import { useWatchedNodesStore } from '../stores/watchedNodesStore';
import { BotBadge } from './BotBadge';
import { LoraBlockButton } from './LoraBlockButton';

export interface NodeDetailHeaderStatusUi {
  label: string;
  dotClass: string;
  textClass: string;
}

export interface NodeDetailHeaderBearingRange {
  bearing: string;
  distance: string;
}

export interface NodeDetailHeaderProps {
  displayName: string;
  nodeId: number;
  protocol: MeshProtocol | undefined;
  /** When true, show MeshCore pubkey / contact badges (avoid protocol === compares here). */
  isMeshcoreProtocol: boolean;
  hwModel: string | undefined;
  longName: string | undefined;
  shortName: string | undefined;
  favorited: boolean;
  closeLabel: string;
  closeButtonRef?: Ref<HTMLButtonElement>;
  onClose: () => void;
  onToggleFavorite: (nodeId: number, favorited: boolean) => void;
  onPublicKeyCopied?: () => void;
  showsNodeNumHexId: boolean;
  hexId: string;
  headerHopsDisplay: number | null | undefined;
  hopsFromTrace: boolean;
  headerHardwareSubtitle: string | null;
  nodeIsBot: boolean;
  mqttIgnored: boolean;
  awaitingNodeInfo: boolean;
  contactPubkey: string | null;
  contactOnRadio: boolean | null;
  radioContactCount: number | null;
  radioContactCritical: number;
  radioContactMax: number;
  bearingRange: NodeDetailHeaderBearingRange | null;
  nodeStatusUi: NodeDetailHeaderStatusUi;
  blockPublicKeyHex?: string;
}

function WatchToggleButton({ nodeId }: { nodeId: number }) {
  const { t } = useTranslation();
  const isWatched = useWatchedNodesStore((s) => s.watchedNodeIds.has(nodeId));
  const toggleWatch = useWatchedNodesStore((s) => s.toggleWatch);
  return (
    <button
      type="button"
      aria-label={isWatched ? t('nodeDetailModal.unwatchNode') : t('nodeDetailModal.watchNode')}
      aria-pressed={isWatched}
      className={`hover:bg-secondary-dark shrink-0 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${isWatched ? 'text-indigo-400' : 'text-muted hover:text-indigo-400'}`}
      onClick={() => {
        toggleWatch(nodeId);
      }}
    >
      {isWatched ? t('nodeDetailModal.unwatchNode') : t('nodeDetailModal.watchNode')}
    </button>
  );
}

/**
 * Shared identity + toolbar for node detail modal and pane. Favorite and close stay pinned
 * top-right; Watch/Block sit under identity so they never crush hops, bearing, or the pubkey.
 */
export function NodeDetailHeader({
  displayName,
  nodeId,
  protocol,
  isMeshcoreProtocol,
  hwModel,
  longName,
  shortName,
  favorited,
  closeLabel,
  closeButtonRef,
  onClose,
  onToggleFavorite,
  onPublicKeyCopied,
  showsNodeNumHexId,
  hexId,
  headerHopsDisplay,
  hopsFromTrace,
  headerHardwareSubtitle,
  nodeIsBot,
  mqttIgnored,
  awaitingNodeInfo,
  contactPubkey,
  contactOnRadio,
  radioContactCount,
  radioContactCritical,
  radioContactMax,
  bearingRange,
  nodeStatusUi,
  blockPublicKeyHex,
}: NodeDetailHeaderProps) {
  const { t } = useTranslation();
  const parentIconTrigger = useParentIconTrigger();

  return (
    <div
      className="border-ink-800 flex shrink-0 flex-col gap-2 border-b px-5 py-4"
      data-testid="node-detail-header"
    >
      <div className="flex items-start justify-between gap-2" data-testid="node-detail-title-row">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h3 id="node-modal-title" className="text-ink-100 truncate text-lg font-semibold">
            {displayName}
          </h3>
          {nodeIsBot && <BotBadge />}
          {mqttIgnored && (
            <span className="text-2xs shrink-0 rounded border border-orange-500/30 bg-orange-500/20 px-1.5 py-0.5 font-medium text-orange-300">
              {t('nodeDetailModal.mqttIgnoredBadge')}
            </span>
          )}
          {awaitingNodeInfo && (
            <span
              className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
              title={t('nodeDetailModal.nodeIncomplete')}
            >
              {t('nodeDetailModal.loadingBadge')}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1" data-testid="node-detail-title-actions">
          <button
            type="button"
            onClick={() => {
              onToggleFavorite(nodeId, !favorited);
            }}
            className="hover:bg-secondary-dark shrink-0 rounded-lg p-1.5 transition-colors"
            aria-label={
              favorited
                ? t('nodeDetailModal.removeFromFavorites')
                : t('nodeDetailModal.addToFavorites')
            }
            aria-pressed={favorited}
          >
            <Star
              aria-hidden
              size={20}
              className={`h-5 w-5 ${favorited ? 'fill-current text-yellow-400' : 'text-muted hover:text-yellow-400'}`}
            />
          </button>
          <button
            type="button"
            ref={closeButtonRef}
            onClick={onClose}
            aria-label={closeLabel}
            title={closeLabel}
            {...{ [PARENT_HOVER_ATTR]: '' }}
            className="hover:bg-secondary-dark text-muted hover:text-ink-200 shrink-0 rounded-lg p-1.5 transition-colors"
          >
            <X aria-hidden className="h-5 w-5" trigger={parentIconTrigger} size={20} />
          </button>
        </div>
      </div>
      <div className="min-w-0" data-testid="node-detail-identity">
        <div className="mt-0.5 flex flex-wrap items-center gap-2" data-testid="node-detail-meta">
          {showsNodeNumHexId && <span className="text-muted font-mono text-xs">{hexId}</span>}
          {headerHopsDisplay != null && (
            <span
              className={`text-xs ${headerHopsDisplay === 0 ? 'text-bright-green' : 'text-ink-400'}`}
              title={
                hopsFromTrace
                  ? t('nodeDetailModal.hopsFromTraceTitle')
                  : t('nodeDetailModal.hopsFromRoutingTitle')
              }
            >
              {t('nodeDetailModal.hopLabel', { count: headerHopsDisplay })}
            </span>
          )}
          {headerHardwareSubtitle != null && (
            <span className="text-muted text-xs">{headerHardwareSubtitle}</span>
          )}
          {isMeshcoreProtocol && contactPubkey && (
            <span
              className="text-2xs shrink-0 rounded border border-green-500/30 bg-green-500/20 px-1.5 py-0.5 font-medium text-green-300"
              title={
                isMeshcoreDmExcludedHwModel(hwModel)
                  ? t('nodeDetailModal.hasPublicKeyNoDm')
                  : t('nodeDetailModal.hasPublicKey')
              }
            >
              <span className="inline-flex items-center gap-1">
                <KeyRound aria-hidden className="h-3 w-3" size={12} />
                {isMeshcoreDmExcludedHwModel(hwModel) ? t('nodeDetailModal.keyBadge') : 'DM'}
              </span>
            </span>
          )}
          {isMeshcoreProtocol &&
            nodeId >= MESHCORE_CHAT_STUB_ID_MIN &&
            nodeId <= MESHCORE_CHAT_STUB_ID_MAX && (
              <span
                className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
                title={t('nodeDetailModal.chatOnlyNode')}
              >
                {t('nodeDetailModal.chatBadge')}
              </span>
            )}
          {isMeshcoreProtocol && contactOnRadio === false && contactPubkey && (
            <span
              className="text-2xs shrink-0 rounded border border-orange-500/30 bg-orange-500/20 px-1.5 py-0.5 font-medium text-orange-300"
              title={t('nodeDetailModal.dbOnlyContact')}
            >
              {t('nodeDetailModal.onlyInDbBadge')}
            </span>
          )}
          {isMeshcoreProtocol && contactOnRadio === true && contactPubkey && (
            <span
              className="text-2xs shrink-0 rounded border border-green-500/30 bg-green-500/20 px-1.5 py-0.5 font-medium text-green-300"
              title={t('nodeDetailModal.syncedContact')}
            >
              {t('nodeDetailModal.syncedBadge')}
            </span>
          )}
          {isMeshcoreProtocol && contactOnRadio === true && !contactPubkey && (
            <span
              className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
              title={t('nodeDetailModal.radioOnlyContact')}
            >
              {t('nodeDetailModal.onRadioBadge')}
            </span>
          )}
          {isMeshcoreProtocol &&
            radioContactCount !== null &&
            !meshcoreReportedMaxContactsIsProtocolCeiling(radioContactMax) &&
            radioContactCount >= radioContactCritical && (
              <span
                className="text-2xs shrink-0 rounded border border-red-500/30 bg-red-500/20 px-1.5 py-0.5 font-medium text-red-300"
                title={t('nodeDetailModal.radioCapacityTitle', {
                  current: radioContactCount,
                  max: radioContactMax,
                })}
              >
                <span className="inline-flex items-center gap-1">
                  <TriangleAlert aria-hidden className="h-3 w-3" size={12} />
                  {radioContactCount}/{radioContactMax}
                </span>
              </span>
            )}
        </div>
        {bearingRange && (
          <div
            className="text-ink-200 mt-0.5 font-mono text-xs"
            title={t('nodeDetailModal.bearingRangeTitle')}
            data-testid="node-bearing-range"
          >
            {t('nodeDetailModal.bearingRange', {
              bearing: bearingRange.bearing,
              distance: bearingRange.distance,
            })}
          </div>
        )}
        {isMeshcoreProtocol && contactPubkey && (
          <div className="mt-1 flex w-full items-start gap-2" data-testid="node-detail-pubkey">
            <span className="text-muted text-2xs font-mono break-all whitespace-normal">
              {contactPubkey}
            </span>
            <button
              type="button"
              aria-label={t('nodeDetailModal.copyPublicKey')}
              title={t('nodeDetailModal.copyPublicKey')}
              onClick={() => {
                void writeClipboardText(contactPubkey)
                  .then(() => {
                    onPublicKeyCopied?.();
                  })
                  .catch((e: unknown) => {
                    console.warn(
                      'mcL0482 [NodeDetailModal] copy pubkey failed ' + errLikeToLogString(e),
                    );
                  });
              }}
              className="text-muted hover:text-ink-200 shrink-0 rounded p-0.5"
            >
              <Copy aria-hidden className="h-3.5 w-3.5" size={14} />
            </button>
          </div>
        )}
      </div>
      <div
        className="flex w-full flex-col items-end gap-1"
        data-testid="node-detail-header-actions"
      >
        <div className="flex w-full flex-wrap items-center justify-end gap-1">
          <WatchToggleButton nodeId={nodeId} />
          <LoraBlockButton
            protocol={protocol}
            nodeId={nodeId}
            nodeName={longName || shortName || String(nodeId)}
            longName={longName}
            publicKeyHex={blockPublicKeyHex}
          />
        </div>
        <span
          className={`text-label flex items-center gap-1 font-medium ${nodeStatusUi.textClass}`}
          title={t('nodeDetailModal.currentNodeStatus')}
        >
          <span className={`inline-block h-2 w-2 rounded-full ${nodeStatusUi.dotClass}`} />
          {nodeStatusUi.label}
        </span>
      </div>
    </div>
  );
}
