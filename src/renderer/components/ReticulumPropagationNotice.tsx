import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { hasEffectiveReticulumPropagationTarget } from '@/renderer/lib/reticulum/reticulumPropagationEffective';
import {
  listDiscoveredPropagationTargets,
  pickAutoPropagationTarget,
  propagationAutoBlacklistSet,
} from '@/renderer/lib/reticulum/reticulumPropagationMode';
import { useReticulumPropagationStore } from '@/renderer/stores/reticulumPropagationStore';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { useToast } from './Toast';

export interface ReticulumPropagationNoticeProps {
  stackLive: boolean;
  onOpenPropagationSettings?: () => void;
}

/** Persistent banner when the stack is up but no remote propagation node is configured. */
export function ReticulumPropagationNotice({
  stackLive,
  onOpenPropagationSettings,
}: ReticulumPropagationNoticeProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const nodes = useReticulumPropagationStore((s) => s.nodes);
  const discovered = useReticulumPropagationStore((s) => s.discovered);
  const autoBlacklistRows = useReticulumPropagationStore((s) => s.autoBlacklist);
  const preferredId = useReticulumPropagationStore((s) => s.preferredId);
  const refreshFromSidecar = useReticulumPropagationStore((s) => s.refreshFromSidecar);
  const addFromDiscovered = useReticulumPropagationStore((s) => s.addFromDiscovered);
  const dismissed = useReticulumPropagationStore((s) => s.chatNoticeDismissed);
  const setChatNoticeDismissed = useReticulumPropagationStore((s) => s.setChatNoticeDismissed);
  const mode = useReticulumPropagationStore((s) => s.propagationMode);
  const autoBlacklist = useMemo(
    () => propagationAutoBlacklistSet(autoBlacklistRows),
    [autoBlacklistRows],
  );

  useEffect(() => {
    if (!stackLive) return;
    void refreshFromSidecar();
  }, [stackLive, refreshFromSidecar]);

  const unconfiguredDiscovered = useMemo(
    () => listDiscoveredPropagationTargets(nodes, discovered, autoBlacklist),
    [nodes, discovered, autoBlacklist],
  );

  if (!stackLive) return null;
  // Off is a deliberate "no propagation node" choice — do not nag to add one.
  if (mode === 'off') return null;
  // Re-enable from Network → Propagation nodes.
  if (dismissed) return null;
  if (
    hasEffectiveReticulumPropagationTarget(nodes, preferredId, mode, discovered, autoBlacklistRows)
  ) {
    return null;
  }

  const discoveryCount = unconfiguredDiscovered.length;
  // Rank discovered for “Add closest”; Auto never soft-upserts — user must add explicitly.
  const closestTarget = pickAutoPropagationTarget(nodes, discovered, autoBlacklist);
  const closestHash =
    closestTarget?.kind === 'discovered'
      ? closestTarget.destinationHash
      : unconfiguredDiscovered[0]?.destinationHash;

  return (
    <div
      role="alert"
      className="mb-2 rounded-lg border border-orange-700/50 bg-orange-900/20 px-3 py-2 text-xs text-orange-100"
    >
      <p>
        {discoveryCount > 0
          ? t('reticulumPropagation.notice.bodyWithDiscoveries', { count: discoveryCount })
          : t('reticulumPropagation.notice.body')}
      </p>
      <div className="mt-1.5 flex flex-wrap gap-3">
        {closestHash ? (
          <button
            type="button"
            className="font-medium text-orange-200 underline hover:text-orange-100"
            aria-label={t('reticulumPropagation.notice.addClosestAria')}
            onClick={() => {
              void addFromDiscovered(closestHash, { prefer: true })
                .then((ok) => {
                  if (!ok) {
                    const errKey =
                      useReticulumPropagationStore.getState().lastAddError ??
                      'reticulumPropagation.addFailed';
                    addToast(t(asAppTranslationKey(errKey)), 'error');
                  }
                })
                .catch((err: unknown) => {
                  console.warn(
                    'mcL0585 [ReticulumPropagationNotice] addFromDiscovered rejected',
                    err,
                  );
                  addToast(t('reticulumPropagation.addFailed'), 'error');
                });
            }}
          >
            {t('reticulumPropagation.notice.addClosest')}
          </button>
        ) : null}
        {onOpenPropagationSettings ? (
          <button
            type="button"
            className="font-medium text-orange-200 underline hover:text-orange-100"
            aria-label={t('reticulumPropagation.notice.openSettingsAria')}
            onClick={onOpenPropagationSettings}
          >
            {t('reticulumPropagation.notice.openSettings')}
          </button>
        ) : null}
        <button
          type="button"
          className="font-medium text-orange-200 underline hover:text-orange-100"
          aria-label={t('reticulumPropagation.notice.dismissAria')}
          onClick={() => {
            setChatNoticeDismissed(true);
          }}
        >
          {t('reticulumPropagation.notice.dismiss')}
        </button>
      </div>
    </div>
  );
}
