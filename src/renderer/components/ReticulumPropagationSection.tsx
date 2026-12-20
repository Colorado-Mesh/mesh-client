import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatRelativeOrIsoDate } from '@/renderer/lib/formatRelativeOrIsoDate';
import {
  startPropagationSyncSingleTarget,
  startPropagationSyncWithTarget,
} from '@/renderer/lib/reticulum/reticulumPropagationAutoApply';
import {
  configuredPropagationDestinationHashes,
  hasPropagationCascadeCandidate,
  isPropagationHashAutoBlacklisted,
  isReticulumPropagationMode,
  propagationAutoBlacklistSet,
  resolvePropagationSyncTargetId,
  type ReticulumPropagationMode,
} from '@/renderer/lib/reticulum/reticulumPropagationMode';
import { RETICULUM_PROPAGATION_REFRESH_MIN_VISIBLE_MS } from '@/renderer/lib/reticulum/reticulumPropagationSync';
import type { Translate } from '@/renderer/lib/translateTypes';
import {
  type DiscoveredPropagationRow,
  useReticulumPropagationStore,
} from '@/renderer/stores/reticulumPropagationStore';
import {
  RETICULUM_PROPAGATION_AUTO_SYNC_INTERVALS_SEC,
  reticulumPropagationAutoSyncOptionKey,
} from '@/shared/reticulumPropagationAutoSync';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { ReticulumPropagationEstablishRecoveryCallout } from './ReticulumPropagationEstablishRecoveryCallout';
import {
  getReticulumPropagationSyncTargetName,
  ReticulumPropagationLastRefreshed,
  ReticulumPropagationRefreshButton,
  ReticulumPropagationSyncProgress,
} from './ReticulumPropagationSyncProgress';
import { useToast } from './Toast';
import { INPUT_BOX_CLASS, SELECT_BOX_CLASS } from './ui/formClasses';

const PROPAGATION_NODE_STATUS_KEYS = new Set([
  'active',
  'idle',
  'known',
  'loading',
  'pending',
  'unknown',
  'online',
]);

function formatPropagationNodeStatus(status: string, t: Translate): string {
  if (PROPAGATION_NODE_STATUS_KEYS.has(status)) {
    return t(asAppTranslationKey(`reticulumPropagation.nodeStatus.${status}`));
  }
  return status;
}

interface DiscoveredPropagationListProps {
  discovered: DiscoveredPropagationRow[];
  configuredHashes: ReadonlySet<string>;
  autoBlacklist: ReadonlySet<string>;
  onAdd: (destinationHash: string, prefer?: boolean) => void;
  onIgnoreForAuto: (destinationHash: string) => void;
  onAllowForAuto: (destinationHash: string) => void;
  adding?: boolean;
  ignoreBusy?: boolean;
}

function DiscoveredPropagationList({
  discovered,
  configuredHashes,
  autoBlacklist,
  onAdd,
  onIgnoreForAuto,
  onAllowForAuto,
  adding = false,
  ignoreBusy = false,
}: Readonly<DiscoveredPropagationListProps>) {
  const { t } = useTranslation();
  const visibleDiscovered = discovered.filter(
    (d) => !configuredHashes.has(d.destination_hash.toLowerCase()),
  );
  const activeRows = visibleDiscovered.filter(
    (d) => !autoBlacklist.has(d.destination_hash.toLowerCase()),
  );
  const ignoredFromDiscovered = visibleDiscovered.filter((d) =>
    autoBlacklist.has(d.destination_hash.toLowerCase()),
  );
  const ignoredOrphanHashes = [...autoBlacklist].filter(
    (hash) =>
      !configuredHashes.has(hash) &&
      !visibleDiscovered.some((d) => d.destination_hash.toLowerCase() === hash),
  );

  return (
    <div
      data-setting-anchor="radio.reticulumPropagation.discoveredNodes"
      className="border-ink-800 mt-4 border-t pt-3"
    >
      <h4 className="text-ink-300 text-xs font-medium">
        {t('reticulumPropagation.discoveredTitle')}
      </h4>
      {activeRows.length === 0 ? (
        <p className="text-muted mt-1 text-xs">{t('reticulumPropagation.discoveredEmpty')}</p>
      ) : (
        <ul className="mt-2 space-y-2 text-sm">
          {activeRows.map((row) => {
            const label = row.display_name?.trim() || row.destination_hash.slice(0, 8);
            return (
              <li
                key={row.destination_hash}
                className="border-ink-800 bg-ink-900/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5"
              >
                <div className="min-w-0">
                  <div className="text-ink-200 truncate">{label}</div>
                  <div className="text-muted text-label flex flex-wrap gap-x-2">
                    <span className="font-mono">
                      {t('reticulumPropagation.discoveredHash', {
                        hash: row.destination_hash.slice(0, 12),
                      })}
                    </span>
                    {row.hops != null ? (
                      <span>{t('reticulumPropagation.discoveredHops', { hops: row.hops })}</span>
                    ) : null}
                    <span>
                      {t('reticulumPropagation.discoveredPeeringCost', {
                        cost: row.peering_cost,
                      })}
                    </span>
                    {!row.node_state ? (
                      <span>{t('reticulumPropagation.discoveredInactive')}</span>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    disabled={adding}
                    className="rounded border border-orange-600 px-2 py-0.5 text-xs text-orange-300 disabled:opacity-40"
                    aria-label={t('reticulumPropagation.discoveredAddAria', { name: label })}
                    onClick={() => {
                      onAdd(row.destination_hash);
                    }}
                  >
                    {t('reticulumPropagation.discoveredAdd')}
                  </button>
                  <button
                    type="button"
                    disabled={adding}
                    className="rounded border border-orange-500 bg-orange-900/30 px-2 py-0.5 text-xs text-orange-200 disabled:opacity-40"
                    aria-label={t('reticulumPropagation.discoveredAddPreferAria', {
                      name: label,
                    })}
                    onClick={() => {
                      onAdd(row.destination_hash, true);
                    }}
                  >
                    {t('reticulumPropagation.discoveredAddPrefer')}
                  </button>
                  <button
                    type="button"
                    disabled={ignoreBusy}
                    className="border-ink-600 text-ink-300 rounded border px-2 py-0.5 text-xs disabled:opacity-40"
                    aria-label={t('reticulumPropagation.ignoreForAutoAria', { name: label })}
                    onClick={() => {
                      onIgnoreForAuto(row.destination_hash);
                    }}
                  >
                    {t('reticulumPropagation.ignoreForAuto')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {ignoredFromDiscovered.length > 0 || ignoredOrphanHashes.length > 0 ? (
        <div className="mt-3">
          <h5 className="text-muted text-label font-medium">
            {t('reticulumPropagation.ignoredForAutoTitle')}
          </h5>
          <p className="text-muted text-label mt-0.5">
            {t('reticulumPropagation.ignoredForAutoHint')}
          </p>
          <ul className="mt-2 space-y-2 text-sm">
            {ignoredFromDiscovered.map((row) => {
              const label = row.display_name?.trim() || row.destination_hash.slice(0, 8);
              return (
                <li
                  key={row.destination_hash}
                  className="border-ink-800/80 bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5 opacity-80"
                >
                  <div className="min-w-0">
                    <div className="text-ink-400 truncate">{label}</div>
                    <div className="text-muted text-label font-mono">
                      {t('reticulumPropagation.discoveredHash', {
                        hash: row.destination_hash.slice(0, 12),
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={ignoreBusy}
                    className="border-ink-600 text-ink-300 rounded border px-2 py-0.5 text-xs disabled:opacity-40"
                    aria-label={t('reticulumPropagation.allowForAutoAria', { name: label })}
                    onClick={() => {
                      onAllowForAuto(row.destination_hash);
                    }}
                  >
                    {t('reticulumPropagation.allowForAuto')}
                  </button>
                </li>
              );
            })}
            {ignoredOrphanHashes.map((hash) => {
              const label = hash.slice(0, 8);
              return (
                <li
                  key={hash}
                  className="border-ink-800/80 bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5 opacity-80"
                >
                  <div className="min-w-0">
                    <div className="text-ink-400 truncate">{label}</div>
                    <div className="text-muted text-label font-mono">
                      {t('reticulumPropagation.discoveredHash', {
                        hash: hash.slice(0, 12),
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={ignoreBusy}
                    className="border-ink-600 text-ink-300 rounded border px-2 py-0.5 text-xs disabled:opacity-40"
                    aria-label={t('reticulumPropagation.allowForAutoAria', { name: label })}
                    onClick={() => {
                      onAllowForAuto(hash);
                    }}
                  >
                    {t('reticulumPropagation.allowForAuto')}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export interface ReticulumPropagationSectionProps {
  onRefresh?: () => void;
  embedded?: boolean;
  /** Navigate to Connection → Interfaces (dual-TCP recovery). */
  onOpenInterfaces?: () => void;
}

export default function ReticulumPropagationSection({
  onRefresh,
  embedded = false,
  onOpenInterfaces,
}: ReticulumPropagationSectionProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const nodes = useReticulumPropagationStore((s) => s.nodes);
  const discovered = useReticulumPropagationStore((s) => s.discovered);
  const autoBlacklistRows = useReticulumPropagationStore((s) => s.autoBlacklist);
  const preferredId = useReticulumPropagationStore((s) => s.preferredId);
  const autoSyncIntervalSec = useReticulumPropagationStore((s) => s.autoSyncIntervalSec);
  const lastPropagationSyncAt = useReticulumPropagationStore((s) => s.lastPropagationSyncAt);
  const sync = useReticulumPropagationStore((s) => s.sync);
  const lastSyncError = useReticulumPropagationStore((s) => s.lastSyncError);
  const syncTargetId = useReticulumPropagationStore((s) => s.syncTargetId);
  const chatNoticeDismissed = useReticulumPropagationStore((s) => s.chatNoticeDismissed);
  const setChatNoticeDismissed = useReticulumPropagationStore((s) => s.setChatNoticeDismissed);
  const refreshFromSidecar = useReticulumPropagationStore((s) => s.refreshFromSidecar);
  const setPreferredOnSidecar = useReticulumPropagationStore((s) => s.setPreferredOnSidecar);
  const setAutoSyncIntervalOnSidecar = useReticulumPropagationStore(
    (s) => s.setAutoSyncIntervalOnSidecar,
  );
  const setModeOnSidecar = useReticulumPropagationStore((s) => s.setModeOnSidecar);
  const mode = useReticulumPropagationStore((s) => s.propagationMode);
  const setPropagationMode = useReticulumPropagationStore((s) => s.setPropagationMode);
  const addPropagationNode = useReticulumPropagationStore((s) => s.addPropagationNode);
  const addFromDiscovered = useReticulumPropagationStore((s) => s.addFromDiscovered);
  const removePropagationNode = useReticulumPropagationStore((s) => s.removePropagationNode);
  const renamePropagationNode = useReticulumPropagationStore((s) => s.renamePropagationNode);
  const addAutoBlacklist = useReticulumPropagationStore((s) => s.addAutoBlacklist);
  const removeAutoBlacklist = useReticulumPropagationStore((s) => s.removeAutoBlacklist);
  const autoBlacklist = propagationAutoBlacklistSet(autoBlacklistRows);
  const [addHash, setAddHash] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [pendingEnableLocal, setPendingEnableLocal] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncStarting, setSyncStarting] = useState(false);
  const [ignoreBusy, setIgnoreBusy] = useState(false);

  const handleSyncNow = (targetId: string, opts?: { singleTargetOnly?: boolean }) => {
    if (syncStarting || sync.active) return;
    setSyncStarting(true);
    const run = opts?.singleTargetOnly
      ? startPropagationSyncSingleTarget(targetId)
      : startPropagationSyncWithTarget(targetId);
    void run
      .then((ok) => {
        setSyncStarting(false);
        const name = getReticulumPropagationSyncTargetName(t('reticulumPropagation.localHostName'));
        if (!ok) {
          const errKey =
            useReticulumPropagationStore.getState().lastSyncError ??
            'reticulumPropagation.syncFailed';
          addToast(
            name
              ? t('reticulumPropagation.syncErrorWithTarget', {
                  name,
                  message: t(asAppTranslationKey(errKey)),
                })
              : t(asAppTranslationKey(errKey)),
            'error',
          );
          return;
        }
        // The cascade waits for the attempt to settle, so success names whichever node
        // actually completed — a discovered/configured remote or the local inbox.
        addToast(
          name
            ? t('reticulumPropagation.syncLocalSettledFor', { name })
            : t('reticulumPropagation.syncLocalSettled'),
          'success',
        );
      })
      .catch((err: unknown) => {
        setSyncStarting(false);
        console.warn('mcL0586 [ReticulumPropagationSection] sync cascade rejected', err);
        addToast(t('reticulumPropagation.syncFailed'), 'error');
      });
  };

  useEffect(() => {
    void refreshFromSidecar();
  }, [refreshFromSidecar]);

  const handleModeChange = (next: ReticulumPropagationMode) => {
    if (!isReticulumPropagationMode(next)) return;
    setPropagationMode(next);
    // Sidecar gates its outbound Direct→PN cascade on the same mode.
    void setModeOnSidecar(next)
      .then((ok) => {
        if (!ok) {
          console.warn('mcL0587 [ReticulumPropagationSection] setModeOnSidecar failed', next);
        }
      })
      .catch((err: unknown) => {
        console.warn('mcL0588 [ReticulumPropagationSection] setModeOnSidecar rejected', err);
      });
    if (next !== 'auto') return;
    // Auto: kick discovered hash sync → configured → local (no Add, no Preferred).
    if (!hasPropagationCascadeCandidate('auto', nodes, discovered, autoBlacklist)) return;
    const target = resolvePropagationSyncTargetId(
      'auto',
      nodes,
      preferredId,
      discovered,
      autoBlacklist,
    );
    if (target == null) return;
    handleSyncNow(target);
  };

  const handleIgnoreForAuto = (destinationHash: string) => {
    if (ignoreBusy) return;
    setIgnoreBusy(true);
    void addAutoBlacklist(destinationHash)
      .then((ok) => {
        setIgnoreBusy(false);
        if (!ok) addToast(t('reticulumPropagation.ignoreForAutoFailed'), 'error');
      })
      .catch((err: unknown) => {
        setIgnoreBusy(false);
        console.warn('mcL0589 [ReticulumPropagationSection] ignoreForAuto rejected', err);
        addToast(t('reticulumPropagation.ignoreForAutoFailed'), 'error');
      });
  };

  const handleAllowForAuto = (destinationHash: string) => {
    if (ignoreBusy) return;
    setIgnoreBusy(true);
    void removeAutoBlacklist(destinationHash)
      .then((ok) => {
        setIgnoreBusy(false);
        if (!ok) addToast(t('reticulumPropagation.allowForAutoFailed'), 'error');
      })
      .catch((err: unknown) => {
        setIgnoreBusy(false);
        console.warn('mcL0590 [ReticulumPropagationSection] allowForAuto rejected', err);
        addToast(t('reticulumPropagation.allowForAutoFailed'), 'error');
      });
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const startedAt = Date.now();
    try {
      await refreshFromSidecar();
      onRefresh?.();
    } finally {
      const elapsed = Date.now() - startedAt;
      const remaining = RETICULUM_PROPAGATION_REFRESH_MIN_VISIBLE_MS - elapsed;
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, remaining);
        });
      }
      setRefreshing(false);
    }
  };

  const handleAddFromDiscovered = (destinationHash: string, prefer = false) => {
    if (adding) return;
    setAdding(true);
    void addFromDiscovered(destinationHash, prefer ? { prefer: true } : undefined)
      .then((ok) => {
        setAdding(false);
        if (!ok) {
          const errKey =
            useReticulumPropagationStore.getState().lastAddError ??
            'reticulumPropagation.addFailed';
          addToast(t(asAppTranslationKey(errKey)), 'error');
        }
      })
      .catch((err: unknown) => {
        setAdding(false);
        console.warn('mcL0591 [ReticulumPropagationSection] addFromDiscovered rejected', err);
        addToast(t('reticulumPropagation.addFailed'), 'error');
      });
  };

  const configuredHashes = configuredPropagationDestinationHashes(nodes);

  const modeHelpKey =
    mode === 'auto'
      ? 'reticulumPropagation.modeHelpAuto'
      : mode === 'manual'
        ? 'reticulumPropagation.modeHelpManual'
        : 'reticulumPropagation.modeHelpOff';

  const bottomSyncTargetId = resolvePropagationSyncTargetId(
    mode,
    nodes,
    preferredId,
    discovered,
    autoBlacklist,
  );
  // Manual resolves Preferred, else a picked remote, else local settle; Off disables Sync.
  // Auto Sync (bottom or per-row) runs the full cascade — ignore firstTargetId.
  const bottomSyncDisabled =
    sync.active ||
    syncStarting ||
    mode === 'off' ||
    (mode === 'manual' && !bottomSyncTargetId) ||
    (mode === 'auto' && !hasPropagationCascadeCandidate('auto', nodes, discovered, autoBlacklist));

  const body = (
    <>
      {!embedded ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-ink-200 text-sm font-medium">
            {t('connectionPanel.reticulumPropagation.title')}
          </h3>
          <ReticulumPropagationRefreshButton
            refreshing={refreshing}
            onRefresh={() => {
              void handleRefresh();
            }}
          />
        </div>
      ) : (
        <ReticulumPropagationRefreshButton
          refreshing={refreshing}
          onRefresh={() => {
            void handleRefresh();
          }}
        />
      )}
      <p className="text-muted text-xs">{t('reticulumPropagation.overviewHint')}</p>
      <div data-setting-anchor="radio.reticulumPropagation.mode" className="space-y-1">
        <label htmlFor="reticulum-propagation-mode" className="text-muted text-xs">
          {t('reticulumPropagation.modeLabel')}
        </label>
        <select
          id="reticulum-propagation-mode"
          value={mode}
          disabled={sync.active}
          onChange={(e) => {
            handleModeChange(e.target.value as ReticulumPropagationMode);
          }}
          className={`${SELECT_BOX_CLASS} w-full max-w-md`}
          aria-label={t('reticulumPropagation.modeAria')}
          aria-describedby="reticulum-propagation-mode-help"
        >
          <option value="off" title={t('reticulumPropagation.modeHelpOff')}>
            {t('reticulumPropagation.modeOff')}
          </option>
          <option value="auto" title={t('reticulumPropagation.modeHelpAuto')}>
            {t('reticulumPropagation.modeAuto')}
          </option>
          <option value="manual" title={t('reticulumPropagation.modeHelpManual')}>
            {t('reticulumPropagation.modeManual')}
          </option>
        </select>
        <p id="reticulum-propagation-mode-help" className="text-muted text-xs">
          {t(modeHelpKey)}
        </p>
        {mode === 'off' ? (
          <div className="mt-2 rounded-lg border border-orange-700/50 bg-orange-900/20 px-3 py-2 text-xs text-orange-100">
            <p>
              {preferredId != null
                ? t('reticulumPropagation.modeOffPreferredInactiveHint')
                : t('reticulumPropagation.modeOffGuidanceHint')}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={sync.active}
                className="font-medium text-orange-200 underline hover:text-orange-100 disabled:opacity-40"
                aria-label={t('reticulumPropagation.modeSwitchAutoAria')}
                onClick={() => {
                  handleModeChange('auto');
                }}
              >
                {t('reticulumPropagation.modeSwitchAuto')}
              </button>
              {preferredId != null ? (
                <button
                  type="button"
                  disabled={sync.active}
                  className="font-medium text-orange-200 underline hover:text-orange-100 disabled:opacity-40"
                  aria-label={t('reticulumPropagation.modeSwitchManualAria')}
                  onClick={() => {
                    handleModeChange('manual');
                  }}
                >
                  {t('reticulumPropagation.modeSwitchManual')}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      <div className="space-y-1">
        <label
          data-setting-anchor="radio.reticulumPropagation.showChatNotice"
          className="text-ink-300 flex items-center gap-2 text-xs"
        >
          <input
            type="checkbox"
            checked={!chatNoticeDismissed}
            onChange={(e) => {
              setChatNoticeDismissed(!e.target.checked);
            }}
            className="accent-brand-green"
            aria-label={t('reticulumPropagation.showChatNoticeAria')}
          />
          {t('reticulumPropagation.showChatNotice')}
        </label>
        <p className="text-muted text-xs">{t('reticulumPropagation.showChatNoticeHint')}</p>
      </div>
      <ReticulumPropagationLastRefreshed />
      <ReticulumPropagationSyncProgress
        cancelLabel={t('reticulumPropagation.cancelSync')}
        cancelAriaLabel={t('reticulumPropagation.cancelSync')}
      />
      <ul
        className={`mt-2 space-y-2 text-sm transition-opacity ${refreshing ? 'opacity-60' : 'opacity-100'}`}
        aria-busy={refreshing}
      >
        {nodes.map((node) => {
          const isLocal = node.id === 'local-prop';
          const isLoading = node.status === 'loading';
          const isRenaming = renamingId === node.id;
          const destHash = node.destination_hash ?? null;
          const ignoredForAuto =
            !isLocal && destHash != null
              ? isPropagationHashAutoBlacklisted(destHash, autoBlacklist)
              : false;
          return (
            <li
              key={node.id}
              className="border-ink-700/60 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5"
            >
              <span className="min-w-0 flex-1">
                {isRenaming ? (
                  <label className="flex flex-wrap items-center gap-2">
                    <span className="sr-only">{t('reticulumPropagation.renameLabel')}</span>
                    <input
                      type="text"
                      value={renameDraft}
                      onChange={(e) => {
                        setRenameDraft(e.target.value);
                      }}
                      className={`${INPUT_BOX_CLASS} min-w-[10rem] flex-1`}
                      aria-label={t('reticulumPropagation.renameLabel')}
                    />
                    <button
                      type="button"
                      className="text-xs text-yellow-400 hover:underline disabled:opacity-40"
                      disabled={!renameDraft.trim()}
                      aria-label={t('reticulumPropagation.renameSaveAria')}
                      onClick={() => {
                        void renamePropagationNode(node.id, renameDraft.trim())
                          .then((ok) => {
                            if (ok) {
                              setRenamingId(null);
                              setRenameDraft('');
                            } else {
                              addToast(t('reticulumPropagation.renameFailed'), 'error');
                            }
                          })
                          .catch((e: unknown) => {
                            console.warn(
                              'mcL0592 [ReticulumPropagationSection] rename ' +
                                errLikeToLogString(e),
                            );
                            addToast(t('reticulumPropagation.renameFailed'), 'error');
                          });
                      }}
                    >
                      {t('reticulumPropagation.renameSave')}
                    </button>
                    <button
                      type="button"
                      className="text-muted text-xs hover:underline"
                      aria-label={t('reticulumPropagation.renameCancelAria')}
                      onClick={() => {
                        setRenamingId(null);
                        setRenameDraft('');
                      }}
                    >
                      {t('common.cancel')}
                    </button>
                  </label>
                ) : (
                  <>
                    {isLocal ? t('reticulumPropagation.localHostName') : node.name} (
                    {formatPropagationNodeStatus(node.status, t)})
                    {isLocal && node.message_count != null ? (
                      <span className="text-muted ml-1 text-xs">
                        {t('reticulumPropagation.localHostStats', {
                          count: node.message_count,
                          bytes: node.storage_bytes ?? 0,
                        })}
                      </span>
                    ) : null}
                    {preferredId === node.id ? (
                      <span className="text-bright-green ml-1 text-xs">
                        {t('reticulumPropagation.preferred')}
                      </span>
                    ) : null}
                  </>
                )}
              </span>
              <span className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="text-xs text-yellow-400 hover:underline disabled:opacity-40"
                  onClick={() => {
                    void setPreferredOnSidecar(node.id)
                      .then((ok) => {
                        if (ok && isLocal) {
                          addToast(t('reticulumPropagation.preferredLocalWarning'), 'warning');
                        } else if (!ok) {
                          addToast(t('reticulumPropagation.setPreferredFailed'), 'error');
                        }
                      })
                      .catch((err: unknown) => {
                        console.warn(
                          'mcL0593 [ReticulumPropagationSection] setPreferred rejected',
                          err,
                        );
                        addToast(t('reticulumPropagation.setPreferredFailed'), 'error');
                      });
                  }}
                  aria-label={t('reticulumPropagation.setPreferred')}
                >
                  {t('reticulumPropagation.setPreferred')}
                </button>
                <button
                  type="button"
                  className="text-xs text-yellow-400 hover:underline disabled:opacity-40"
                  // Local inbox cannot settle until its messagestore finishes loading.
                  disabled={sync.active || syncStarting || mode === 'off' || isLoading}
                  onClick={() => {
                    handleSyncNow(node.id);
                  }}
                  aria-label={t('reticulumPropagation.syncNowFor', { name: node.name })}
                >
                  {syncStarting
                    ? t('reticulumPropagation.syncStarting')
                    : t('reticulumPropagation.syncNow')}
                </button>
                <button
                  type="button"
                  className="text-xs text-yellow-400 hover:underline"
                  onClick={() => {
                    if (isLocal && !node.enabled) {
                      setPendingEnableLocal(true);
                      return;
                    }
                    void window.electronAPI.reticulum
                      .proxyPost(
                        `/api/v1/propagation/${node.id}/${node.enabled ? 'disable' : 'enable'}`,
                        {},
                      )
                      .then(handleRefresh)
                      .catch((err: unknown) => {
                        console.warn(
                          'mcL0594 [ReticulumPropagationSection] enable/disable proxyPost rejected',
                          err,
                        );
                        addToast(
                          t(
                            node.enabled
                              ? 'reticulumPropagation.disableFailed'
                              : 'reticulumPropagation.enableFailed',
                          ),
                          'error',
                        );
                      });
                  }}
                  aria-label={
                    node.enabled
                      ? t('reticulumPropagation.disableAria', { name: node.name })
                      : t('reticulumPropagation.enableAria', { name: node.name })
                  }
                >
                  {node.enabled
                    ? t('connectionPanel.reticulumPropagation.disable')
                    : t('connectionPanel.reticulumPropagation.enable')}
                </button>
                {!isLocal && destHash ? (
                  <button
                    type="button"
                    className="text-ink-400 text-xs hover:underline disabled:opacity-40"
                    disabled={ignoreBusy}
                    onClick={() => {
                      if (ignoredForAuto) handleAllowForAuto(destHash);
                      else handleIgnoreForAuto(destHash);
                    }}
                    aria-label={t(
                      ignoredForAuto
                        ? 'reticulumPropagation.allowForAutoAria'
                        : 'reticulumPropagation.ignoreForAutoAria',
                      { name: node.name },
                    )}
                  >
                    {t(
                      ignoredForAuto
                        ? 'reticulumPropagation.allowForAuto'
                        : 'reticulumPropagation.ignoreForAuto',
                    )}
                  </button>
                ) : null}
                {!isLocal && !isRenaming ? (
                  <>
                    <button
                      type="button"
                      className="text-xs text-yellow-400 hover:underline"
                      onClick={() => {
                        setRenamingId(node.id);
                        setRenameDraft(node.name);
                      }}
                      aria-label={t('reticulumPropagation.renameAria', { name: node.name })}
                    >
                      {t('reticulumPropagation.rename')}
                    </button>
                    <button
                      type="button"
                      className="text-xs text-red-400 hover:underline"
                      onClick={() => {
                        setPendingDelete({ id: node.id, name: node.name });
                      }}
                      aria-label={t('reticulumPropagation.deleteAria', { name: node.name })}
                    >
                      {t('reticulumPropagation.delete')}
                    </button>
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      <div
        data-setting-anchor="radio.reticulumPropagation.autoSyncInterval"
        className="mt-3 space-y-1"
      >
        <label htmlFor="reticulum-propagation-auto-sync" className="text-muted text-xs">
          {t('reticulumPropagation.autoSyncIntervalLabel')}
        </label>
        <select
          id="reticulum-propagation-auto-sync"
          value={autoSyncIntervalSec}
          disabled={sync.active}
          onChange={(e) => {
            const sec = Number(e.target.value);
            void setAutoSyncIntervalOnSidecar(sec)
              .then((ok) => {
                if (!ok) {
                  console.warn(
                    'mcL0595 [ReticulumPropagationSection] setAutoSyncIntervalOnSidecar failed',
                    sec,
                  );
                }
              })
              .catch((err: unknown) => {
                console.warn(
                  'mcL0596 [ReticulumPropagationSection] setAutoSyncIntervalOnSidecar rejected',
                  err,
                );
              });
          }}
          className={`${SELECT_BOX_CLASS} w-full max-w-md`}
          aria-label={t('reticulumPropagation.autoSyncIntervalAria')}
        >
          {RETICULUM_PROPAGATION_AUTO_SYNC_INTERVALS_SEC.map((sec) => (
            <option key={sec} value={sec}>
              {t(asAppTranslationKey(reticulumPropagationAutoSyncOptionKey(sec)))}
            </option>
          ))}
        </select>
        {lastPropagationSyncAt ? (
          <p className="text-muted text-xs">
            {t('reticulumPropagation.lastSynced', {
              time: formatRelativeOrIsoDate(lastPropagationSyncAt, t),
            })}
          </p>
        ) : null}
      </div>
      <div
        data-setting-anchor="radio.reticulumPropagation.syncNow"
        className="mt-3 flex flex-wrap gap-2"
      >
        <button
          type="button"
          disabled={bottomSyncDisabled}
          className="rounded border border-orange-600 px-2 py-1 text-xs text-orange-300 disabled:opacity-40"
          aria-label={t('reticulumPropagation.syncNowPreferredAria')}
          aria-busy={syncStarting}
          onClick={() => {
            handleSyncNow(bottomSyncTargetId ?? 'local-prop');
          }}
        >
          {syncStarting
            ? t('reticulumPropagation.syncStarting')
            : t('reticulumPropagation.syncNow')}
        </button>
      </div>
      <p className="text-muted mt-1 text-xs">{t('reticulumPropagation.localHostHint')}</p>
      <p className="text-muted mt-1 text-xs">{t('reticulumPropagation.syncPathHint')}</p>
      <ReticulumPropagationEstablishRecoveryCallout
        lastSyncError={lastSyncError}
        retryTargetId={
          syncTargetId && syncTargetId !== 'local-prop'
            ? syncTargetId
            : (preferredId ?? bottomSyncTargetId)
        }
        syncBusy={sync.active || syncStarting}
        onRetrySync={(targetId) => {
          handleSyncNow(targetId, { singleTargetOnly: true });
        }}
        onOpenInterfaces={onOpenInterfaces}
      />
      {adding ? (
        <output className="text-muted mt-1 block text-xs">
          {t('reticulumPropagation.addProbing')}
        </output>
      ) : null}
      <DiscoveredPropagationList
        discovered={discovered}
        configuredHashes={configuredHashes}
        autoBlacklist={autoBlacklist}
        onAdd={handleAddFromDiscovered}
        onIgnoreForAuto={handleIgnoreForAuto}
        onAllowForAuto={handleAllowForAuto}
        adding={adding}
        ignoreBusy={ignoreBusy}
      />
      <div
        data-setting-anchor="radio.reticulumPropagation.addNode"
        className="mt-3 flex flex-wrap items-end gap-2"
      >
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs">
          <span className="text-muted">{t('reticulumPropagation.addNodeLabel')}</span>
          <input
            type="text"
            value={addHash}
            onChange={(e) => {
              setAddHash(e.target.value);
            }}
            placeholder={t('reticulumPropagation.addNodePlaceholder')}
            className={INPUT_BOX_CLASS}
            aria-label={t('reticulumPropagation.addNodeLabel')}
            disabled={adding}
          />
        </label>
        <button
          type="button"
          disabled={!addHash.trim() || adding}
          className="rounded border border-orange-600 px-2 py-1 text-xs text-orange-300 disabled:opacity-40"
          onClick={() => {
            if (adding) return;
            setAdding(true);
            void addPropagationNode(addHash.trim())
              .then((ok) => {
                setAdding(false);
                if (ok) {
                  setAddHash('');
                  void handleRefresh();
                } else {
                  const errKey =
                    useReticulumPropagationStore.getState().lastAddError ??
                    'reticulumPropagation.addFailed';
                  addToast(t(asAppTranslationKey(errKey)), 'error');
                }
              })
              .catch((err: unknown) => {
                setAdding(false);
                console.warn(
                  'mcL0597 [ReticulumPropagationSection] addPropagationNode rejected',
                  err,
                );
                addToast(t('reticulumPropagation.addFailed'), 'error');
              });
          }}
        >
          {adding ? t('reticulumPropagation.addProbing') : t('reticulumPropagation.addNode')}
        </button>
      </div>
      {pendingDelete ? (
        <ConfirmModal
          title={t('reticulumPropagation.deleteConfirmTitle')}
          message={t('reticulumPropagation.deleteConfirmBody', { name: pendingDelete.name })}
          confirmLabel={t('reticulumPropagation.deleteConfirm')}
          danger
          onConfirm={() => {
            const id = pendingDelete.id;
            void removePropagationNode(id)
              .then((ok) => {
                if (ok) {
                  setPendingDelete(null);
                } else {
                  addToast(t('reticulumPropagation.deleteFailed'), 'error');
                }
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL0598 [ReticulumPropagationSection] remove ' + errLikeToLogString(e),
                );
                addToast(t('reticulumPropagation.deleteFailed'), 'error');
              });
          }}
          onCancel={() => {
            setPendingDelete(null);
          }}
        />
      ) : null}
      {pendingEnableLocal ? (
        <ConfirmModal
          title={t('reticulumPropagation.enableLocalHostConfirmTitle')}
          message={t('reticulumPropagation.enableLocalHostConfirmBody')}
          confirmLabel={t('reticulumPropagation.enableLocalHostConfirm')}
          danger
          onConfirm={() => {
            setPendingEnableLocal(false);
            void window.electronAPI.reticulum
              .proxyPost('/api/v1/propagation/local-prop/enable', {})
              .then(handleRefresh)
              .catch((err: unknown) => {
                console.warn(
                  'mcL0599 [ReticulumPropagationSection] local-prop enable proxyPost rejected',
                  err,
                );
                addToast(t('reticulumPropagation.enableFailed'), 'error');
              });
          }}
          onCancel={() => {
            setPendingEnableLocal(false);
          }}
        />
      ) : null}
    </>
  );

  if (embedded) return body;

  return <div className="bg-deep-black border-ink-700 rounded-lg border p-4">{body}</div>;
}
