import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import { useChartTheme } from '@/renderer/lib/charts';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { buildRadioHealthSeries, latestDefinedValue } from '@/renderer/lib/radioHealthSeries';
import type { MeshProtocol } from '@/renderer/lib/types';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';
import { RADIO_HEALTH_RETENTION_MS, type RadioHealthSample } from '@/shared/radioHealth';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { ChartFrame } from './ChartFrame';

type RangeKey = '1h' | '24h' | '7d';
const RANGE_MS: Record<RangeKey, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': RADIO_HEALTH_RETENTION_MS,
};
const RANGE_LABEL_KEYS: Record<RangeKey, string> = {
  '1h': 'nodeDetailModal.radioHealth.range.1h',
  '24h': 'nodeDetailModal.radioHealth.range.24h',
  '7d': 'nodeDetailModal.radioHealth.range.7d',
};

export interface RadioHealthChartsProps {
  protocol: MeshProtocol;
  identityId: string | null;
  radioId: number;
  /** Bumped whenever fresh local stats arrive; triggers a reload of the bounded history. */
  refreshToken?: number | null;
}

function formatTime(at: number, range: RangeKey, use24HourTime: boolean): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: !use24HourTime,
  });
  if (range === '7d') {
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${time}`;
  }
  return time;
}

function formatPctTooltip(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : '—';
}

function formatDbmTooltip(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(0)} dBm` : '—';
}

export function RadioHealthCharts({
  protocol,
  identityId,
  radioId,
  refreshToken,
}: RadioHealthChartsProps) {
  const { t } = useTranslation();
  const { theme, tooltip, tick } = useChartTheme();
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const [range, setRange] = useState<RangeKey>('24h');
  const [loadedState, setLoadedState] = useState<{
    key: string;
    samples: RadioHealthSample[];
    loaded: boolean;
    loadError: boolean;
    now: number;
  }>({ key: '', samples: [], loaded: false, loadError: false, now: 0 });
  const queryKey = `${protocol}:${identityId ?? ''}:${radioId}`;

  useEffect(() => {
    if (!identityId || radioId <= 0) return;
    let cancelled = false;
    const load = window.electronAPI?.db?.getRadioHealthSamples;
    if (!load) {
      queueMicrotask(() => {
        if (cancelled) return;
        setLoadedState({
          key: queryKey,
          samples: [],
          loaded: true,
          loadError: false,
          now: Date.now(),
        });
      });
      return () => {
        cancelled = true;
      };
    }
    const since = Date.now() - RADIO_HEALTH_RETENTION_MS;
    void load(protocol, identityId, radioId, since)
      .then((rows) => {
        if (cancelled) return;
        setLoadedState({
          key: queryKey,
          samples: Array.isArray(rows) ? rows : [],
          loaded: true,
          loadError: false,
          now: Date.now(),
        });
      })
      .catch((e: unknown) => {
        console.debug('[RadioHealthCharts] load failed ' + errLikeToLogString(e));
        if (cancelled) return;
        setLoadedState((prev) =>
          prev.key === queryKey && prev.loaded
            ? { ...prev, loadError: true }
            : { key: queryKey, samples: [], loaded: true, loadError: true, now: Date.now() },
        );
      });
    return () => {
      cancelled = true;
    };
  }, [identityId, protocol, queryKey, radioId, refreshToken]);

  const samples = useMemo(
    () => (loadedState.key === queryKey ? loadedState.samples : []),
    [loadedState.key, loadedState.samples, queryKey],
  );
  const loaded = loadedState.key === queryKey && loadedState.loaded;
  const loadError = loadedState.key === queryKey && loadedState.loadError;
  const points = useMemo(() => buildRadioHealthSeries(samples), [samples]);
  const visiblePoints = useMemo(() => {
    const cutoff = loadedState.now - RANGE_MS[range];
    return points
      .filter((point) => point.at >= cutoff)
      .map((point) => ({
        ...point,
        time: formatTime(point.at, range, use24HourTime),
      }));
  }, [loadedState.now, points, range, use24HourTime]);
  if (!identityId || radioId <= 0) return null;
  const latestLoad = latestDefinedValue(points, 'loadPct');
  const latestError = latestDefinedValue(points, 'errorPct');
  const latestNoise = latestDefinedValue(points, 'noiseFloorDbm');
  const hasErrorData = samples.some((sample) => sample.recvErrors != null);
  // Require at least two non-null points to draw a line trend; a single point with dot={false}
  // renders an empty SVG grid instead of the `needMoreSamples` guidance.
  const hasRateData = visiblePoints.filter((point) => point.loadPct != null).length >= 2;
  const hasNoiseData = visiblePoints.filter((point) => point.noiseFloorDbm != null).length >= 2;

  return (
    <div className="border-ink-800 mt-3 space-y-2 border-t pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="text-ink-300 text-xs font-semibold">
          {t('nodeDetailModal.radioHealth.heading')}
        </h5>
        <div
          className="flex gap-1"
          role="group"
          aria-label={t('nodeDetailModal.radioHealth.rangeAria')}
        >
          {(['1h', '24h', '7d'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={range === value}
              onClick={() => {
                setRange(value);
              }}
              className={`text-2xs rounded px-1.5 py-0.5 ${
                range === value
                  ? 'bg-ink-700 text-ink-100'
                  : 'text-muted hover:bg-ink-800 hover:text-ink-100'
              }`}
            >
              {t(asAppTranslationKey(RANGE_LABEL_KEYS[value]))}
            </button>
          ))}
        </div>
      </div>
      <p className="text-muted text-2xs">{t('nodeDetailModal.radioHealth.note')}</p>

      {!loaded ? (
        <p className="text-muted text-xs" role="status">
          {t('nodeDetailModal.radioHealth.loading')}
        </p>
      ) : samples.length === 0 && !loadError ? (
        <p className="text-muted text-xs" role="status">
          {t('nodeDetailModal.radioHealth.empty')}
        </p>
      ) : loadError && samples.length === 0 ? (
        <p className="text-xs text-red-400" role="alert">
          {t('nodeDetailModal.radioHealth.loadFailed')}
        </p>
      ) : (
        <>
          {loadError && (
            <p className="text-xs text-red-400" role="alert">
              {t('nodeDetailModal.radioHealth.loadFailed')}
            </p>
          )}
          <dl className="text-ink-200 grid grid-cols-3 gap-2 font-mono text-xs">
            <div>
              <dt className="text-muted font-sans">
                {t('nodeDetailModal.radioHealth.latestLoad')}
              </dt>
              <dd>{latestLoad == null ? '—' : `${latestLoad.toFixed(1)}%`}</dd>
            </div>
            <div>
              <dt className="text-muted font-sans">
                {t('nodeDetailModal.radioHealth.latestErrors')}
              </dt>
              <dd>{latestError == null ? '—' : `${latestError.toFixed(1)}%`}</dd>
            </div>
            <div>
              <dt className="text-muted font-sans">
                {t('nodeDetailModal.radioHealth.latestNoise')}
              </dt>
              <dd>{latestNoise == null ? '—' : `${latestNoise.toFixed(0)} dBm`}</dd>
            </div>
          </dl>
          {!hasErrorData && (
            <p className="text-muted text-2xs">
              {t('nodeDetailModal.radioHealth.errorsUnsupported')}
            </p>
          )}
          <ChartFrame
            ariaLabel={t('nodeDetailModal.radioHealth.loadChartAria')}
            size="compact"
            empty={!hasRateData}
            emptyMessage={t('nodeDetailModal.radioHealth.needMoreSamples')}
            title={t('nodeDetailModal.radioHealth.loadChartTitle')}
          >
            <LineChart data={visiblePoints} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={theme.border} opacity={0.4} />
              <XAxis dataKey="time" minTickGap={24} tick={tick} />
              <YAxis domain={[0, 100]} width={34} tick={tick} unit="%" />
              <Tooltip {...tooltip} formatter={formatPctTooltip} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line
                type="monotone"
                dataKey="loadPct"
                name={t('nodeDetailModal.radioHealth.seriesLoad')}
                stroke={theme.accent}
                dot={false}
                connectNulls={false}
                strokeWidth={2}
              />
              <Line
                type="monotone"
                dataKey="rxPct"
                name={t('nodeDetailModal.radioHealth.seriesRx')}
                stroke={theme.success}
                dot={false}
                connectNulls={false}
              />
              <Line
                type="monotone"
                dataKey="txPct"
                name={t('nodeDetailModal.radioHealth.seriesTx')}
                stroke={theme.warning}
                dot={false}
                connectNulls={false}
              />
              {hasErrorData && (
                <Line
                  type="monotone"
                  dataKey="errorPct"
                  name={t('nodeDetailModal.radioHealth.seriesErrors')}
                  stroke={theme.danger}
                  dot={false}
                  connectNulls={false}
                />
              )}
            </LineChart>
          </ChartFrame>
          <ChartFrame
            ariaLabel={t('nodeDetailModal.radioHealth.noiseChartAria')}
            size="compact"
            empty={!hasNoiseData}
            emptyMessage={t('nodeDetailModal.radioHealth.needMoreSamples')}
            title={t('nodeDetailModal.radioHealth.noiseChartTitle')}
          >
            <LineChart data={visiblePoints} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={theme.border} opacity={0.4} />
              <XAxis dataKey="time" minTickGap={24} tick={tick} />
              <YAxis width={42} tick={tick} domain={['auto', 'auto']} unit=" dBm" />
              <Tooltip {...tooltip} formatter={formatDbmTooltip} />
              <Line
                type="monotone"
                dataKey="noiseFloorDbm"
                name={t('nodeDetailModal.radioHealth.seriesNoise')}
                stroke={theme.indigo}
                dot={false}
                connectNulls={false}
                strokeWidth={2}
              />
            </LineChart>
          </ChartFrame>
        </>
      )}
    </div>
  );
}
