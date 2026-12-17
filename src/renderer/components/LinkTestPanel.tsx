import { ChevronDown, ChevronRight, Play, Square } from 'lucide-react-motion';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import { ICON_SM_PLUS } from '@/renderer/lib/icons/iconClass';
import type { LinkTestTraceResult } from '@/renderer/lib/linkTestTrace';
import {
  LINK_TEST_ALLOWED_INTERVALS_MS,
  LINK_TEST_MAX_SAMPLES,
  type LinkTestIntervalMs,
  type LinkTestRun,
  type LinkTestSample,
} from '@/shared/radioHealth';

import { ChartFrame } from './charts/ChartFrame';

interface ActiveRun {
  startedAt: number;
  finishedAt: number | null;
  intervalMs: LinkTestIntervalMs;
  maxSamples: number;
  status: 'running' | 'completed' | 'cancelled';
  samples: LinkTestSample[];
}

const RESULT_GRACE_AFTER_REQUEST_MS = 2_000;
const SAMPLE_LIMIT_OPTIONS = [5, 10, 20, LINK_TEST_MAX_SAMPLES] as const;

export interface LinkTestPanelProps {
  identityId: string | null;
  radioId: number;
  targetId: number;
  canTrace: boolean;
  requestTrace: (signal: AbortSignal) => Promise<LinkTestTraceResult>;
}

function intervalLabel(t: ReturnType<typeof useTranslation>['t'], ms: number): string {
  return ms === 20_000
    ? t('linkTest.interval20s')
    : ms === 60_000
      ? t('linkTest.interval1m')
      : t('linkTest.interval5m');
}

function runErrorKey(meta: {
  identityId: string;
  radioId: number;
  targetId: number;
  startedAt: number;
}): string {
  return `${meta.identityId}:${meta.radioId}:${meta.targetId}:${meta.startedAt}`;
}

export function LinkTestPanel({
  identityId,
  radioId,
  targetId,
  canTrace,
  requestTrace,
}: LinkTestPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [intervalMs, setIntervalMs] = useState<LinkTestIntervalMs>(60_000);
  const [maxSamples, setMaxSamples] = useState<number>(10);
  const [run, setRun] = useState<ActiveRun | null>(null);
  const [savedRuns, setSavedRuns] = useState<LinkTestRun[]>([]);
  const [selectedSavedId, setSelectedSavedId] = useState<number | null>(null);
  const [waitingForResult, setWaitingForResult] = useState(false);
  const [saveErrorKey, setSaveErrorKey] = useState<string | null>(null);

  const runningRef = useRef(false);
  const generationRef = useRef(0);
  const samplesRef = useRef<LinkTestSample[]>([]);
  const metaRef = useRef<{
    identityId: string;
    radioId: number;
    targetId: number;
    startedAt: number;
    intervalMs: LinkTestIntervalMs;
    maxSamples: number;
  } | null>(null);
  const awaitingRef = useRef<{ generation: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const resultTimerRef = useRef<number | null>(null);
  const nextTimerRef = useRef<number | null>(null);
  const requestTraceRef = useRef(requestTrace);
  const canTraceRef = useRef(canTrace);
  const persistRef = useRef<(status: 'completed' | 'cancelled', samples: LinkTestSample[]) => void>(
    () => {},
  );
  const loadSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const scopeRef = useRef({ identityId, radioId, targetId });
  const prevScopeKeyRef = useRef(`${identityId}:${radioId}:${targetId}`);
  const displayedKeyRef = useRef<string | null>(null);
  scopeRef.current = { identityId, radioId, targetId };

  useEffect(() => {
    requestTraceRef.current = requestTrace;
    canTraceRef.current = canTrace;
  }, [canTrace, requestTrace]);

  const clearTimers = useCallback(() => {
    if (resultTimerRef.current != null) {
      window.clearTimeout(resultTimerRef.current);
      resultTimerRef.current = null;
    }
    if (nextTimerRef.current != null) {
      window.clearTimeout(nextTimerRef.current);
      nextTimerRef.current = null;
    }
  }, []);

  const loadSaved = useCallback(() => {
    const seq = ++loadSeqRef.current;
    if (!identityId) {
      setSavedRuns([]);
      setSelectedSavedId(null);
      return;
    }
    const getRuns = window.electronAPI?.db?.getLinkTestRuns;
    if (!getRuns) return;
    void getRuns('meshcore', identityId, targetId)
      .then((rows) => {
        if (loadSeqRef.current !== seq) return;
        if (scopeRef.current.identityId !== identityId || scopeRef.current.targetId !== targetId) {
          return;
        }
        setSavedRuns(Array.isArray(rows) ? rows : []);
      })
      .catch((e: unknown) => {
        console.debug('[LinkTestPanel] failed to load saved runs', e);
      });
  }, [identityId, targetId]);

  useEffect(() => {
    let cancelled = false;
    const nextScopeKey = `${identityId}:${radioId}:${targetId}`;
    const scopeChanged = prevScopeKeyRef.current !== nextScopeKey;
    prevScopeKeyRef.current = nextScopeKey;
    if (scopeChanged) metaRef.current = null;
    queueMicrotask(() => {
      if (cancelled) return;
      if (scopeChanged) setRun(null);
      setSelectedSavedId(null);
      setSaveErrorKey(null);
      loadSaved();
    });
    return () => {
      cancelled = true;
      loadSeqRef.current += 1;
    };
  }, [identityId, loadSaved, radioId, targetId]);

  const persistRun = useCallback(
    (status: 'completed' | 'cancelled', samples: LinkTestSample[]) => {
      const meta = metaRef.current;
      if (!meta) return;
      const save = window.electronAPI?.db?.saveLinkTestRun;
      if (!save) return;
      const errorKey = runErrorKey(meta);
      const saveSeq = ++saveSeqRef.current;
      const isSameScope = (): boolean =>
        scopeRef.current.identityId === meta.identityId &&
        scopeRef.current.targetId === meta.targetId;
      const isCurrentSave = (): boolean =>
        saveSeqRef.current === saveSeq &&
        displayedKeyRef.current === errorKey &&
        isSameScope() &&
        scopeRef.current.radioId === meta.radioId;
      void save({
        protocol: 'meshcore',
        identityId: meta.identityId,
        radioId: meta.radioId,
        targetId: meta.targetId,
        startedAt: meta.startedAt,
        finishedAt: Math.max(meta.startedAt, Date.now()),
        intervalMs: meta.intervalMs,
        maxSamples: meta.maxSamples,
        status,
        samples,
      })
        .then((saved) => {
          if (saved?.id == null) {
            if (isCurrentSave()) setSaveErrorKey(errorKey);
            return;
          }
          if (isCurrentSave()) {
            setSaveErrorKey((prev) => (prev === errorKey ? null : prev));
          }
          if (isSameScope()) loadSaved();
        })
        .catch((e: unknown) => {
          console.debug('[LinkTestPanel] failed to save run', e);
          if (isCurrentSave()) setSaveErrorKey(errorKey);
        });
    },
    [loadSaved],
  );
  useEffect(() => {
    persistRef.current = persistRun;
  }, [persistRun]);

  function finishRun(status: 'completed' | 'cancelled') {
    if (!runningRef.current) return;
    runningRef.current = false;
    generationRef.current += 1;
    awaitingRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    setWaitingForResult(false);
    clearTimers();
    const finishedAt = metaRef.current
      ? Math.max(metaRef.current.startedAt, Date.now())
      : Date.now();
    const samples = [...samplesRef.current];
    persistRef.current(status, samples);
    setRun((prev) => (prev ? { ...prev, status, finishedAt, samples } : prev));
  }

  function recordSample(sample: LinkTestSample) {
    if (!runningRef.current || !metaRef.current) return;
    awaitingRef.current = null;
    setWaitingForResult(false);
    if (resultTimerRef.current != null) {
      window.clearTimeout(resultTimerRef.current);
      resultTimerRef.current = null;
    }
    const samples = [...samplesRef.current, sample];
    samplesRef.current = samples;
    setRun((prev) => (prev ? { ...prev, samples } : prev));
    if (samples.length >= metaRef.current.maxSamples) {
      finishRun('completed');
      return;
    }
    const generation = generationRef.current;
    nextTimerRef.current = window.setTimeout(() => {
      nextTimerRef.current = null;
      if (!runningRef.current || generation !== generationRef.current) return;
      beginSample();
    }, metaRef.current.intervalMs);
  }

  function beginSample() {
    if (!runningRef.current || !canTraceRef.current) return;
    const generation = generationRef.current;
    awaitingRef.current = { generation };
    setWaitingForResult(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    // Wait for the runtime request to settle before deciding the outcome. Each attempt carries
    // its own result and abort signal, so a reply cannot be attributed to a later run.
    void Promise.resolve(requestTraceRef.current(controller.signal))
      .then(({ outcome, result }) => {
        if (!runningRef.current || awaitingRef.current?.generation !== generation) return;
        if (abortRef.current === controller) abortRef.current = null;
        if (outcome === 'ok' && result) {
          const lastHopSnr =
            result.pathSnrs.length > 0 ? result.pathSnrs[result.pathSnrs.length - 1] : null;
          recordSample({
            at: Date.now(),
            ok: true,
            rttMs: null,
            forwardSnr: Number.isFinite(result.lastSnr) ? result.lastSnr : null,
            returnSnr: lastHopSnr != null && Number.isFinite(lastHopSnr) ? lastHopSnr : null,
          });
          return;
        }
        if (outcome === 'ok') {
          // Legacy fallback without an attached result: wait a short grace window, then record a
          // lost attempt.
          resultTimerRef.current = window.setTimeout(() => {
            resultTimerRef.current = null;
            if (!runningRef.current || awaitingRef.current?.generation !== generation) return;
            recordSample({
              at: Date.now(),
              ok: false,
              rttMs: null,
              forwardSnr: null,
              returnSnr: null,
            });
          }, RESULT_GRACE_AFTER_REQUEST_MS);
          return;
        }
        if (outcome === 'lost') {
          recordSample({
            at: Date.now(),
            ok: false,
            rttMs: null,
            forwardSnr: null,
            returnSnr: null,
          });
          return;
        }
        // Never transmitted or cancelled: end the run as cancelled rather than counting a loss.
        finishRun('cancelled');
      })
      .catch((e: unknown) => {
        console.debug('[LinkTestPanel] trace request failed', e);
        if (runningRef.current && awaitingRef.current?.generation === generation) {
          finishRun('cancelled');
        }
      });
  }

  // Stop when the radio disconnects or the target/identity changes. The cleanup also records
  // an interrupted run when the panel unmounts (closing Node Detail, leaving the app).
  const handleCanTraceChange = useEffectEvent(() => {
    if (!canTrace && runningRef.current) finishRun('cancelled');
  });
  useEffect(() => {
    handleCanTraceChange();
  }, [canTrace]);
  useEffect(
    () => () => {
      if (runningRef.current) {
        runningRef.current = false;
        generationRef.current += 1;
        awaitingRef.current = null;
        abortRef.current?.abort();
        abortRef.current = null;
        clearTimers();
        const samples = [...samplesRef.current];
        persistRef.current('cancelled', samples);
        setWaitingForResult(false);
        setRun(null);
      }
    },
    [clearTimers, identityId, radioId, targetId],
  );

  const saveActiveRunOnUnload = useEffectEvent(() => {
    if (!runningRef.current || !metaRef.current) return;
    const meta = metaRef.current;
    const samples = [...samplesRef.current];
    const finishedAt = Math.max(meta.startedAt, Date.now());
    const payload = {
      protocol: 'meshcore' as const,
      identityId: meta.identityId,
      radioId: meta.radioId,
      targetId: meta.targetId,
      startedAt: meta.startedAt,
      finishedAt,
      intervalMs: meta.intervalMs,
      maxSamples: meta.maxSamples,
      status: 'cancelled' as const,
      samples,
    };
    runningRef.current = false;
    generationRef.current += 1;
    awaitingRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    clearTimers();
    setWaitingForResult(false);
    setRun((prev) => (prev ? { ...prev, status: 'cancelled', finishedAt, samples } : prev));
    const syncSave = window.electronAPI?.db?.saveLinkTestRunSync;
    if (syncSave) {
      try {
        const saved = syncSave(payload);
        if (saved?.id == null) setSaveErrorKey(runErrorKey(meta));
      } catch (e: unknown) {
        console.debug('[LinkTestPanel] sync save on unload failed', e);
        setSaveErrorKey(runErrorKey(meta));
      }
      return;
    }
    const asyncSave = window.electronAPI?.db?.saveLinkTestRun;
    if (asyncSave) {
      void asyncSave(payload).catch((e: unknown) => {
        console.debug('[LinkTestPanel] save on unload failed', e);
      });
    }
  });

  useEffect(() => {
    const onUnload = (): void => {
      saveActiveRunOnUnload();
    };
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const startRun = () => {
    if (!canTrace || runningRef.current || !identityId || radioId <= 0) return;
    clearTimers();
    saveSeqRef.current += 1;
    setSaveErrorKey(null);
    const startedAt = Date.now();
    generationRef.current += 1;
    samplesRef.current = [];
    metaRef.current = { identityId, radioId, targetId, startedAt, intervalMs, maxSamples };
    runningRef.current = true;
    setSelectedSavedId(null);
    setRun({
      startedAt,
      finishedAt: null,
      intervalMs,
      maxSamples,
      status: 'running',
      samples: [],
    });
    beginSample();
  };

  const displayedSaved = useMemo(
    () => savedRuns.find((entry) => entry.id === selectedSavedId) ?? null,
    [savedRuns, selectedSavedId],
  );
  const displayed: ActiveRun | null = run ?? displayedSaved;
  const activeMeta = metaRef.current;
  const displayedKey = displayed
    ? run
      ? activeMeta?.startedAt === run.startedAt
        ? runErrorKey(activeMeta)
        : `run:${run.startedAt}`
      : displayedSaved
        ? `saved:${displayedSaved.id}`
        : `run:${displayed.startedAt}`
    : null;
  displayedKeyRef.current = displayedKey;
  const samples = displayed?.samples ?? [];
  const answered = samples.filter((sample) => sample.ok).length;
  const lost = samples.length - answered;
  const isRunning = run?.status === 'running';
  const chartData = samples.map((sample, index) => ({
    index: index + 1,
    destination: sample.ok ? sample.forwardSnr : null,
    lastHop: sample.ok ? sample.returnSnr : null,
  }));

  return (
    <div className="bg-deep-black border-ink-800 mt-3 rounded-xl border">
      <button
        type="button"
        onClick={() => {
          if (open && runningRef.current) finishRun('cancelled');
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        className="hover:bg-sidebar-active-bg/60 text-ink-300 flex w-full items-center gap-1.5 rounded-xl px-3 py-2 text-left text-xs font-medium"
      >
        {open ? (
          <ChevronDown aria-hidden className={`${ICON_SM_PLUS} text-muted`} size={14} />
        ) : (
          <ChevronRight aria-hidden className={`${ICON_SM_PLUS} text-muted`} size={14} />
        )}
        {t('linkTest.heading')}
      </button>
      {open && (
        <div className="border-ink-800 space-y-2 border-t px-3 py-2 text-xs">
          <p className="text-muted">{t('linkTest.description')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-muted">{t('linkTest.intervalLabel')}</span>
              <select
                value={intervalMs}
                disabled={isRunning}
                onChange={(event) => {
                  setIntervalMs(Number(event.target.value) as LinkTestIntervalMs);
                }}
                className="border-ink-700 bg-ink-900 text-ink-100 rounded border px-2 py-1"
              >
                {LINK_TEST_ALLOWED_INTERVALS_MS.map((value) => (
                  <option key={value} value={value}>
                    {intervalLabel(t, value)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted">{t('linkTest.samplesLabel')}</span>
              <select
                value={maxSamples}
                disabled={isRunning}
                onChange={(event) => {
                  setMaxSamples(Number(event.target.value));
                }}
                className="border-ink-700 bg-ink-900 text-ink-100 rounded border px-2 py-1"
              >
                {SAMPLE_LIMIT_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            {isRunning ? (
              <button
                type="button"
                onClick={() => {
                  finishRun('cancelled');
                }}
                className="border-ink-700 text-ink-100 hover:bg-ink-800 inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5"
              >
                <Square aria-hidden size={12} />
                {t('linkTest.stop')}
              </button>
            ) : (
              <button
                type="button"
                disabled={!canTrace || !identityId || radioId <= 0}
                onClick={startRun}
                className="bg-brand-green text-app-bg hover:bg-brand-green/90 inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-medium disabled:opacity-40"
              >
                <Play aria-hidden size={12} />
                {t('linkTest.start')}
              </button>
            )}
          </div>
          <p className="text-muted" role="status">
            {isRunning
              ? waitingForResult
                ? t('linkTest.waiting', {
                    count: samples.length,
                    max: run?.maxSamples ?? maxSamples,
                  })
                : t('linkTest.nextSample', {
                    interval: intervalLabel(t, run?.intervalMs ?? intervalMs),
                    count: samples.length,
                    max: run?.maxSamples ?? maxSamples,
                  })
              : t('linkTest.preflight', {
                  count: maxSamples,
                  interval: intervalLabel(t, intervalMs),
                })}
          </p>
          {displayed && displayed.status !== 'running' && samples.length === 0 && (
            <p className="text-muted">
              {displayed.status === 'completed'
                ? t('linkTest.statusCompleted')
                : t('linkTest.statusCancelled')}
            </p>
          )}
          {saveErrorKey && saveErrorKey === displayedKey && samples.length === 0 && (
            <p className="text-xs text-red-400" role="alert">
              {t('linkTest.saveFailed')}
            </p>
          )}
          {displayed && samples.length > 0 && (
            <div className="space-y-2">
              <p className="text-ink-200">
                {t('linkTest.summary', { answered, lost, total: samples.length })}
              </p>
              {displayed.status !== 'running' && (
                <p className="text-muted">
                  {displayed.status === 'completed'
                    ? t('linkTest.statusCompleted')
                    : t('linkTest.statusCancelled')}
                </p>
              )}
              {saveErrorKey && saveErrorKey === displayedKey && (
                <p className="text-xs text-red-400" role="alert">
                  {t('linkTest.saveFailed')}
                </p>
              )}
              <ChartFrame
                ariaLabel={t('linkTest.chartAria')}
                size="compact"
                empty={answered === 0}
                emptyMessage={t('linkTest.noAnswers')}
                title={t('linkTest.chartTitle')}
              >
                <LineChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
                  <XAxis dataKey="index" tick={{ fontSize: 10 }} />
                  <YAxis width={38} tick={{ fontSize: 10 }} unit=" dB" domain={['auto', 'auto']} />
                  <Tooltip />
                  <Line
                    type="monotone"
                    dataKey="destination"
                    name={t('linkTest.seriesDestination')}
                    stroke="#38bdf8"
                    dot={{ r: 3 }}
                    connectNulls={false}
                    strokeWidth={2}
                  />
                  <Line
                    type="monotone"
                    dataKey="lastHop"
                    name={t('linkTest.seriesLastHop')}
                    stroke="#f59e0b"
                    dot={{ r: 3 }}
                    connectNulls={false}
                    strokeWidth={2}
                  />
                </LineChart>
              </ChartFrame>
            </div>
          )}
          {savedRuns.length > 0 && (
            <div className="space-y-1">
              <h5 className="text-muted font-medium">{t('linkTest.savedRuns')}</h5>
              <ul className="max-h-24 space-y-0.5 overflow-y-auto">
                {savedRuns.slice(0, 10).map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (isRunning) return;
                        saveSeqRef.current += 1;
                        setSaveErrorKey(null);
                        setRun(null);
                        setSelectedSavedId(entry.id);
                      }}
                      disabled={isRunning}
                      className={`w-full rounded px-1.5 py-0.5 text-left ${
                        selectedSavedId === entry.id
                          ? 'bg-ink-700 text-ink-100'
                          : 'text-muted hover:bg-ink-800 hover:text-ink-100'
                      }`}
                    >
                      {new Date(entry.startedAt).toLocaleString()} —{' '}
                      {t('linkTest.runSummary', {
                        answered: entry.samples.filter((sample) => sample.ok).length,
                        lost: entry.samples.filter((sample) => !sample.ok).length,
                      })}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
