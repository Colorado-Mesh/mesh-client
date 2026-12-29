import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { AppTranslationKey } from '@/renderer/lib/i18nKeys';
import { formatScanProfileSummary } from '@/renderer/lib/radioProfileScan/format';
import type {
  ProfileScanProgress,
  SteppedProfileScanResult,
} from '@/renderer/lib/radioProfileScan/steppedScan';
import type { Translate } from '@/renderer/lib/translateTypes';
import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

import { LocalDiscoveryCard } from './LocalDiscoveryCard';
import { buttonClassName } from './ui/Button';
import { CHECKBOX_CLASS, SELECT_BOX_SM_CLASS } from './ui/formClasses';

const DWELL_OPTIONS_SECS = [5, 15, 30, 60] as const;
const TIER_KEYS: Readonly<Record<string, AppTranslationKey>> = {
  coordinated: 'connectionPanel.reticulumInterfaces.rfProfile.coordinated',
  community: 'connectionPanel.reticulumInterfaces.rfProfile.community',
  fallback: 'connectionPanel.reticulumInterfaces.rfProfile.fallback',
  legacy: 'connectionPanel.reticulumInterfaces.rfProfile.legacy',
};

function scanTierLabel(t: Translate, tier: string): string {
  const key = TIER_KEYS[tier];
  return key ? t(key) : tier;
}

export const DEFAULT_SCAN_DWELL_SECS = 15;

export interface SteppedProfileScanPanelProps {
  testId: string;
  resultsTestId?: string;
  title: string;
  description: string;
  profiles: readonly RegionalRadioProfile[];
  selectedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  dwellSecs: number;
  onDwellChange: (seconds: number) => void;
  extraHeader?: ReactNode;
  notReadyMessages?: readonly string[];
  startDisabled: boolean;
  onStart: () => void;
  showTier?: boolean;
  scan: {
    running: boolean;
    progress: ProfileScanProgress | null;
    result: SteppedProfileScanResult | null;
    error: string | null;
    cancel: () => void;
  };
}

export function SteppedProfileScanPanel({
  testId,
  resultsTestId,
  title,
  description,
  profiles,
  selectedIds,
  onToggle,
  onSelectAll,
  onClear,
  dwellSecs,
  onDwellChange,
  extraHeader,
  notReadyMessages = [],
  startDisabled,
  onStart,
  showTier = false,
  scan,
}: SteppedProfileScanPanelProps) {
  const { t } = useTranslation();
  const selectedCount = profiles.filter((profile) => selectedIds.has(profile.id)).length;

  return (
    <LocalDiscoveryCard testId={testId}>
      <div className="space-y-1">
        <h3 className="text-ink-100 text-sm font-semibold">{title}</h3>
        <p className="text-muted text-xs">{description}</p>
      </div>
      {extraHeader}
      {notReadyMessages.map((message) => (
        <p key={message} className="text-muted text-xs">
          {message}
        </p>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClassName('secondary', 'sm')}
          disabled={scan.running}
          onClick={onSelectAll}
        >
          {t('radioPanel.localDiscovery.selectAll')}
        </button>
        <button
          type="button"
          className={buttonClassName('ghost', 'sm')}
          disabled={scan.running}
          onClick={onClear}
        >
          {t('radioPanel.localDiscovery.clear')}
        </button>
        <span className="text-muted text-xs">
          {t('radioPanel.localDiscovery.selectedCount', { count: selectedCount })}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${testId}-dwell`} className="text-muted text-xs">
          {t('radioPanel.localDiscovery.dwellLabel')}
        </label>
        <select
          id={`${testId}-dwell`}
          className={SELECT_BOX_SM_CLASS}
          value={dwellSecs}
          disabled={scan.running}
          onChange={(event) => {
            onDwellChange(Number(event.target.value));
          }}
        >
          {DWELL_OPTIONS_SECS.map((secs) => (
            <option key={secs} value={secs}>
              {t('radioPanel.localDiscovery.dwellOption', { seconds: secs })}
            </option>
          ))}
        </select>
        <span className="text-muted text-xs">{t('radioPanel.localDiscovery.dwellNote')}</span>
      </div>

      <fieldset className="space-y-1" disabled={scan.running}>
        <legend className="text-ink-300 mb-1 text-xs font-medium">
          {t('radioPanel.localDiscovery.profilesLabel')}
        </legend>
        <div className="border-ink-800 max-h-64 space-y-1 overflow-y-auto rounded border p-2">
          {profiles.map((profile) => (
            <label
              key={profile.id}
              className="text-ink-200 flex cursor-pointer items-start gap-2 text-xs"
            >
              <input
                type="checkbox"
                className={CHECKBOX_CLASS}
                checked={selectedIds.has(profile.id)}
                onChange={() => {
                  onToggle(profile.id);
                }}
              />
              <span>
                <span className="font-medium">{profile.label}</span>{' '}
                <span className="text-muted">{formatScanProfileSummary(profile)}</span>
                {showTier && profile.tier ? (
                  <span className="text-muted"> · {scanTierLabel(t, profile.tier)}</span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={buttonClassName('primary', 'sm')}
          disabled={startDisabled}
          onClick={onStart}
        >
          {t('radioPanel.localDiscovery.start')}
        </button>
        {scan.running && (
          <button
            type="button"
            className={buttonClassName('danger', 'sm')}
            onClick={() => {
              scan.cancel();
            }}
          >
            {t('radioPanel.localDiscovery.cancel')}
          </button>
        )}
        {scan.running && scan.progress && (
          <span role="status" className="text-ink-300 text-xs">
            {scan.progress.phase === 'restoring'
              ? t('radioPanel.localDiscovery.restoring')
              : scan.progress.profile
                ? t('radioPanel.localDiscovery.progress', {
                    index: scan.progress.index,
                    total: scan.progress.total,
                    profile: scan.progress.profile.label,
                  })
                : t('radioPanel.localDiscovery.progressGeneric')}
          </span>
        )}
      </div>

      {scan.error && (
        <p role="alert" className="text-xs text-red-400">
          {t('radioPanel.localDiscovery.scanFailed', { message: scan.error })}
        </p>
      )}

      {scan.result && (
        <div className="space-y-2" data-testid={resultsTestId}>
          <p className="text-ink-200 text-xs" role="status">
            {scan.result.cancelled
              ? t('radioPanel.localDiscovery.cancelled')
              : scan.result.stoppedOnError
                ? t('radioPanel.localDiscovery.stoppedOnError')
                : t('radioPanel.localDiscovery.complete')}
          </p>
          {scan.result.restoreError && (
            <p role="alert" className="text-xs text-red-400">
              {t('radioPanel.localDiscovery.restoreFailed', {
                message: scan.result.restoreError,
              })}
            </p>
          )}
          <ul className="space-y-1">
            {scan.result.results.map(({ profile, hits, error }) => (
              <li
                key={profile.id}
                className="bg-ink-800/50 rounded px-2 py-1.5 text-xs"
                data-testid={`local-discovery-result-${profile.id}`}
              >
                <div className="text-ink-200 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{profile.label}</span>
                  <span className="text-muted">{formatScanProfileSummary(profile)}</span>
                </div>
                {error ? (
                  <p className="text-xs text-red-400">
                    {t('radioPanel.localDiscovery.profileFailed', { message: error })}
                  </p>
                ) : hits.length === 0 ? (
                  <p className="text-muted">{t('radioPanel.localDiscovery.noHits')}</p>
                ) : (
                  <ul className="mt-1 space-y-0.5">
                    {hits.map((hit) => {
                      const details = [
                        hit.hops != null
                          ? t('radioPanel.localDiscovery.hops', { count: hit.hops })
                          : null,
                        hit.model ?? null,
                        hit.detail ?? null,
                      ].filter((part): part is string => part != null && part !== '');
                      return (
                        <li key={hit.id} className="text-ink-300">
                          {hit.name}
                          {details.length > 0 ? ` — ${details.join(' · ')}` : ''}
                          {hit.snr != null
                            ? ` · ${t('radioPanel.localDiscovery.snr', { value: hit.snr })}`
                            : ''}
                          {hit.rssi != null
                            ? ` · ${t('radioPanel.localDiscovery.rssi', { value: hit.rssi })}`
                            : ''}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </LocalDiscoveryCard>
  );
}
