import { useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { bundledWllamaThreadCount } from '@/renderer/lib/aiWorkerHost';
import { memoryGaugeBars } from '@/renderer/lib/charts/memoryGaugeBars';
import {
  type CoiMemorySample,
  getCoiMemorySnapshot,
  sampleCoiMemoryNow,
  subscribeCoiMemorySnapshot,
} from '@/renderer/lib/coiMemorySampler';
import {
  latestConnectionFailureAt,
  shouldPromptForConnectionCapture,
} from '@/renderer/lib/connectionCapturePrompt';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { largestMemoryGauges } from '@/renderer/lib/memoryGaugeDeltas';
import { resolveMemoryProfile } from '@/renderer/lib/memoryProfile';
import { buildRendererMemorySparklineSegments } from '@/renderer/lib/rendererMemorySparkline';
import { getRendererTimingsSnapshot } from '@/renderer/lib/rendererTimings';
import { useConnectionDiagnosticsStore } from '@/renderer/stores/connectionDiagnosticsStore';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';
import type { HeapSnapshotFailureReason } from '@/shared/heapSnapshot';
import type { SupportBundleMode } from '@/shared/support-bundle.types';

import { MemoryGaugeChart } from './charts/MemoryGaugeChart';
import { buttonClassName } from './ui/Button';
import { SettingsCollapsible } from './ui/SettingsSection';

export interface AppSupportSectionProps {
  exporting: SupportBundleMode | null;
  onExport: (mode: SupportBundleMode) => Promise<void>;
}

function formatSignedMemory(bytes: number, formatMemory: (bytes: number) => string): string {
  const abs = formatMemory(Math.abs(bytes));
  if (bytes > 0) return `+${abs}`;
  if (bytes < 0) return `−${abs}`;
  return abs;
}

type HeapSnapshotUiState =
  | { phase: 'idle' }
  | { phase: 'confirm' }
  | { phase: 'capturing' }
  | { phase: 'done'; filePath: string; bytes: number }
  | { phase: 'failed'; reason: HeapSnapshotFailureReason };

const IDLE_HEAP_SNAPSHOT: HeapSnapshotUiState = { phase: 'idle' };

export function AppSupportSection({ exporting, onExport }: AppSupportSectionProps) {
  const { t, i18n } = useTranslation();
  const [capturePrompt, setCapturePrompt] = useState(false);

  const handleExportGithub = useCallback(async (): Promise<void> => {
    let promptNeeded = false;
    try {
      const failureAt = latestConnectionFailureAt(
        useConnectionDiagnosticsStore.getState().byProtocol,
      );
      if (failureAt !== null) {
        const capture = await window.electronAPI.log.getConnectionDebugCaptureStatus();
        promptNeeded = shouldPromptForConnectionCapture(failureAt, capture, Date.now());
      }
    } catch (err) {
      // Never block an export on the capture check.
      console.debug('[AppSupportSection] capture check failed:', err);
    }
    if (promptNeeded) {
      setCapturePrompt(true);
      return;
    }
    await onExport('github');
  }, [onExport]);

  const handleStartCaptureFromPrompt = useCallback(async (): Promise<void> => {
    try {
      await window.electronAPI.log.startConnectionDebugCapture();
    } catch (err) {
      console.debug('[AppSupportSection] start capture failed:', err);
    }
    setCapturePrompt(false);
  }, []);

  const [heapSnapshot, setHeapSnapshot] = useState<HeapSnapshotUiState>(IDLE_HEAP_SNAPSHOT);

  const handleCaptureHeapSnapshot = useCallback(async (): Promise<void> => {
    setHeapSnapshot({ phase: 'capturing' });
    try {
      const result = await window.electronAPI.app.captureRendererHeapSnapshot();
      setHeapSnapshot(
        result.ok
          ? { phase: 'done', filePath: result.filePath, bytes: result.bytes }
          : { phase: 'failed', reason: result.reason },
      );
    } catch (err) {
      console.debug('[AppSupportSection] heap snapshot failed:', err);
      setHeapSnapshot({ phase: 'failed', reason: 'unavailable' });
    }
  }, []);

  const handleRevealHeapSnapshot = useCallback(async (): Promise<void> => {
    try {
      await window.electronAPI.app.revealRendererHeapSnapshot();
    } catch (err) {
      console.debug('[AppSupportSection] reveal heap snapshot failed:', err);
    }
  }, []);

  const memory = useSyncExternalStore(subscribeCoiMemorySnapshot, getCoiMemorySnapshot);
  const use24Hour = useTimeFormatStore((state) => state.use24HourTime);
  const latest = memory.samples.at(-1);
  const previous = memory.samples.length >= 2 ? memory.samples.at(-2) : undefined;
  const source = latest?.source ?? 'user-agent';
  const samples = memory.samples.filter((sample) => (sample.source ?? 'user-agent') === source);
  const canSample = memory.supported && !memory.sampling;
  const timings = getRendererTimingsSnapshot();
  const memoryProfile = resolveMemoryProfile();
  const threadBudget = bundledWllamaThreadCount();
  const sabAvailable = typeof SharedArrayBuffer === 'function';
  const formatMemory = (bytes: number) =>
    new Intl.NumberFormat(i18n.resolvedLanguage, {
      style: 'unit',
      unit: 'megabyte',
      maximumFractionDigits: 1,
    }).format(bytes / 1_000_000);
  const formatCount = (n: number) => new Intl.NumberFormat(i18n.resolvedLanguage).format(n);
  const formatSignedCount = (n: number) => (n > 0 ? `+${formatCount(n)}` : formatCount(n));
  const gaugeRows = largestMemoryGauges(latest?.gauges, previous?.gauges);
  const gaugeBars = memoryGaugeBars(gaugeRows);
  const sparklineSegments = buildRendererMemorySparklineSegments(samples);
  const workingSetDelta = latest && previous ? latest.bytes - previous.bytes : undefined;
  const jsHeapDelta =
    latest?.jsHeapBytes != null && previous?.jsHeapBytes != null
      ? latest.jsHeapBytes - previous.jsHeapBytes
      : undefined;

  function historyDetail(sample: CoiMemorySample, index: number): string {
    const prior = index > 0 ? samples[index - 1] : undefined;
    const parts = [formatMemory(sample.bytes)];
    if (sample.jsHeapBytes != null) {
      parts.push(t('appPanel.memoryHistoryHeap', { value: formatMemory(sample.jsHeapBytes) }));
    }
    if (prior) {
      parts.push(
        t('appPanel.memoryHistoryDelta', {
          value: formatSignedMemory(sample.bytes - prior.bytes, formatMemory),
        }),
      );
    }
    return parts.join(' · ');
  }

  return (
    <>
      <SettingsCollapsible
        title={t('appPanel.supportSection')}
        description={t('appPanel.supportSectionDesc')}
      >
        <p className="text-muted mb-3 text-xs" role="note">
          {t('appPanel.verboseLoggingSupportHint')}
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div data-setting-anchor="app.support.exportForGitHub" className="space-y-2">
            <button
              type="button"
              aria-label={t('appPanel.exportForGitHub')}
              disabled={exporting !== null}
              onClick={() => void handleExportGithub()}
              className={buttonClassName('primary', 'md')}
            >
              {exporting === 'github' ? t('common.loading') : t('appPanel.exportForGitHubButton')}
            </button>
            <p className="text-muted text-xs">{t('appPanel.exportForGitHubDesc')}</p>
            {capturePrompt ? (
              <div
                role="group"
                aria-label={t('connectionTroubleshooter.exportPrompt.title')}
                className="border-ink-700 rounded-card space-y-2 border p-3"
              >
                <p className="text-ink-200 text-xs font-semibold">
                  {t('connectionTroubleshooter.exportPrompt.title')}
                </p>
                <p className="text-muted text-xs">
                  {t('connectionTroubleshooter.exportPrompt.body')}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={buttonClassName('primary', 'sm')}
                    aria-label={t('connectionTroubleshooter.exportPrompt.startCaptureAria')}
                    onClick={() => void handleStartCaptureFromPrompt()}
                  >
                    {t('connectionTroubleshooter.exportPrompt.startCapture')}
                  </button>
                  <button
                    type="button"
                    className={buttonClassName('secondary', 'sm')}
                    aria-label={t('connectionTroubleshooter.exportPrompt.exportAnywayAria')}
                    onClick={() => {
                      setCapturePrompt(false);
                      void onExport('github');
                    }}
                  >
                    {t('connectionTroubleshooter.exportPrompt.exportAnyway')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <div data-setting-anchor="app.support.exportForDeveloper" className="space-y-2">
            <button
              type="button"
              aria-label={t('appPanel.exportForDeveloper')}
              disabled={exporting !== null}
              onClick={() => void onExport('developer')}
              className={buttonClassName('secondary', 'md')}
            >
              {exporting === 'developer'
                ? t('common.loading')
                : t('appPanel.exportForDeveloperButton')}
            </button>
            <p className="text-xs text-orange-300">{t('appPanel.exportForDeveloperWarning')}</p>
          </div>
        </div>
      </SettingsCollapsible>

      <SettingsCollapsible
        title={t('appPanel.memoryTitle')}
        anchorId="app.support.rendererMemory"
        titleAs="h3"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            aria-label={t('appPanel.memorySampleNow')}
            disabled={!canSample}
            onClick={() => void sampleCoiMemoryNow()}
            className={buttonClassName('secondary', 'sm')}
          >
            {memory.sampling ? t('appPanel.memorySampling') : t('appPanel.memorySampleNow')}
          </button>
          <button
            type="button"
            aria-label={t('appPanel.heapSnapshotButton')}
            disabled={heapSnapshot.phase === 'capturing'}
            onClick={() => {
              setHeapSnapshot({ phase: 'confirm' });
            }}
            className={buttonClassName('secondary', 'sm')}
          >
            {t('appPanel.heapSnapshotButton')}
          </button>
        </div>
        {heapSnapshot.phase === 'confirm' ? (
          <div
            role="group"
            aria-label={t('appPanel.heapSnapshotConfirmTitle')}
            className="border-ink-700 rounded-card space-y-2 border p-3"
          >
            <p className="text-ink-200 text-xs font-semibold">
              {t('appPanel.heapSnapshotConfirmTitle')}
            </p>
            <p className="text-muted text-xs">{t('appPanel.heapSnapshotConfirmBody')}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={buttonClassName('primary', 'sm')}
                aria-label={t('appPanel.heapSnapshotConfirmStart')}
                onClick={() => void handleCaptureHeapSnapshot()}
              >
                {t('appPanel.heapSnapshotConfirmStart')}
              </button>
              <button
                type="button"
                className={buttonClassName('secondary', 'sm')}
                aria-label={t('common.cancel')}
                onClick={() => {
                  setHeapSnapshot(IDLE_HEAP_SNAPSHOT);
                }}
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : null}
        <div aria-live="polite" className="space-y-1">
          {heapSnapshot.phase === 'capturing' ? (
            <p className="text-muted text-xs">{t('appPanel.heapSnapshotCapturing')}</p>
          ) : null}
          {heapSnapshot.phase === 'failed' ? (
            <p className="text-xs text-orange-300">
              {t(`appPanel.heapSnapshotFailed.${heapSnapshot.reason}`)}
            </p>
          ) : null}
          {heapSnapshot.phase === 'done' ? (
            <>
              <p className="text-muted text-xs break-all">
                {t('appPanel.heapSnapshotDone', {
                  size: formatMemory(heapSnapshot.bytes),
                  path: heapSnapshot.filePath,
                })}
              </p>
              <button
                type="button"
                className={buttonClassName('secondary', 'sm')}
                aria-label={t('appPanel.heapSnapshotReveal')}
                onClick={() => void handleRevealHeapSnapshot()}
              >
                {t('appPanel.heapSnapshotReveal')}
              </button>
            </>
          ) : null}
        </div>
        <div
          className="border-ink-800 bg-ink-900/40 space-y-1 rounded-lg border p-2"
          data-setting-anchor="app.support.coiCapability"
          aria-label={t('appPanel.coiCapabilityTitle')}
        >
          <p className="text-ink-200 text-xs font-medium">{t('appPanel.coiCapabilityTitle')}</p>
          <p className="text-muted text-xs">
            {t('appPanel.coiCapabilityIsolated', {
              value: memory.crossOriginIsolated ? t('appPanel.coiYes') : t('appPanel.coiNo'),
            })}
          </p>
          <p className="text-muted text-xs">
            {t('appPanel.coiCapabilitySab', {
              value: sabAvailable ? t('appPanel.coiYes') : t('appPanel.coiNo'),
            })}
          </p>
          <p className="text-muted text-xs">
            {t('appPanel.coiCapabilityThreads', { count: threadBudget })}
          </p>
          <p className="text-muted text-xs">
            {t('appPanel.coiCapabilityTiming', {
              value:
                timings.resolutionLabel === 'fine'
                  ? t('appPanel.coiTimingFine')
                  : t('appPanel.coiTimingCoarse'),
            })}
          </p>
        </div>
        <p className="text-muted text-xs">
          {source === 'renderer-process'
            ? t('appPanel.memoryRendererProcess')
            : t('appPanel.memoryDescription')}
        </p>
        {memoryProfile === 'constrained' && (
          <p className="text-muted text-xs" role="note">
            {t('appPanel.memoryProfileConstrainedNote')}
          </p>
        )}
        {!memory.crossOriginIsolated && source === 'renderer-process' && (
          <p className="text-muted text-xs">{t('appPanel.memoryProcessOnly')}</p>
        )}
        <p className="text-muted text-xs">
          {memory.crossOriginIsolated
            ? t('appPanel.memoryIsolated')
            : t('appPanel.memoryNotIsolated')}
        </p>
        {!memory.supported && (
          <p className="text-muted text-xs">{t('appPanel.memoryUnsupported')}</p>
        )}
        <div role="status" className="text-ink-200 space-y-1 text-sm">
          {memory.failed ? (
            <p className="text-orange-300">{t('appPanel.memoryFailed')}</p>
          ) : latest ? (
            <>
              <div className="border-ink-800 bg-ink-900/40 space-y-1 rounded-lg border p-2">
                <p className="font-mono tabular-nums">
                  {t('appPanel.memoryLatest', { value: formatMemory(latest.bytes) })}
                </p>
                {latest.jsHeapBytes != null && (
                  <p className="text-muted font-mono text-xs tabular-nums">
                    {t('appPanel.memoryJsHeap', { value: formatMemory(latest.jsHeapBytes) })}
                  </p>
                )}
                {workingSetDelta != null && (
                  <p className="text-muted font-mono text-xs tabular-nums">
                    {t('appPanel.memoryDeltaWorkingSet', {
                      value: formatSignedMemory(workingSetDelta, formatMemory),
                    })}
                  </p>
                )}
                {jsHeapDelta != null && (
                  <p className="text-muted font-mono text-xs tabular-nums">
                    {t('appPanel.memoryDeltaJsHeap', {
                      value: formatSignedMemory(jsHeapDelta, formatMemory),
                    })}
                  </p>
                )}
                {latest.domNodes != null && (
                  <p className="text-muted text-xs">
                    {t('appPanel.memoryDomNodes', { count: latest.domNodes })}
                  </p>
                )}
              </div>
              {gaugeRows.length > 0 && (
                <div className="border-ink-800 bg-ink-900/40 space-y-1 rounded-lg border p-2">
                  <p className="text-ink-200 text-xs font-medium">
                    {t('appPanel.memoryGaugesTitle')}
                  </p>
                  <ul className="text-muted mt-1 space-y-0.5 font-mono text-xs tabular-nums">
                    {gaugeRows.map((row) => (
                      <li key={row.key}>
                        {row.delta === undefined
                          ? t('appPanel.memoryGaugeRow', {
                              name: row.key,
                              value: formatCount(row.value),
                            })
                          : t('appPanel.memoryGaugeRowDelta', {
                              name: row.key,
                              value: formatCount(row.value),
                              delta: formatSignedCount(row.delta),
                            })}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : memory.supported ? (
            <p className="text-muted text-xs">{t('appPanel.memoryEmpty')}</p>
          ) : null}
        </div>
        {sparklineSegments.length > 0 && gaugeBars.length > 0 ? (
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <svg
              viewBox="0 0 300 50"
              preserveAspectRatio="none"
              className="text-bright-green h-12 w-full"
              aria-hidden="true"
            >
              {sparklineSegments.map((points) => (
                <polyline
                  key={points}
                  points={points}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                />
              ))}
            </svg>
            <MemoryGaugeChart rows={gaugeRows} />
          </div>
        ) : sparklineSegments.length > 0 ? (
          <svg
            viewBox="0 0 300 50"
            preserveAspectRatio="none"
            className="text-bright-green h-12 w-full"
            aria-hidden="true"
          >
            {sparklineSegments.map((points) => (
              <polyline
                key={points}
                points={points}
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              />
            ))}
          </svg>
        ) : gaugeBars.length > 0 ? (
          <MemoryGaugeChart rows={gaugeRows} />
        ) : null}
        {latest && (
          <details className="text-muted text-xs">
            <summary className="cursor-pointer">{t('appPanel.memoryHistory')}</summary>
            <ul className="mt-2 space-y-1 font-mono tabular-nums">
              {samples.map((sample, index) => (
                <li key={`${sample.at}:${index}`} className="flex flex-wrap justify-between gap-2">
                  <time dateTime={new Date(sample.at).toISOString()}>
                    {formatDisplayTime(sample.at, { use24Hour, withSeconds: true })}
                  </time>
                  <span>{historyDetail(sample, index)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </SettingsCollapsible>
    </>
  );
}
