import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { MeshcoreTraceResultEntry } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import { meshcoreTracePathLenToHops } from '@/renderer/lib/meshcoreUtils';
import type { MeshNode } from '@/renderer/lib/types';

import { useModalFocusTrap } from '../hooks/useModalFocusTrap';

const MAX_REP_CHECK = 20;
const RESULT_SETTLE_MS = 1200;

export interface RepCheckDialogProps {
  repeaters: readonly MeshNode[];
  traceResults?: ReadonlyMap<number, MeshcoreTraceResultEntry>;
  isConnected?: boolean;
  onPing: (nodeId: number) => Promise<boolean | undefined>;
  onClose: () => void;
}

/** Bounded batch Rep Check: one explicit trace per selected repeater, sequential, no background run. */
export function RepCheckDialog({
  repeaters,
  traceResults,
  isConnected = true,
  onPing,
  onClose,
}: RepCheckDialogProps) {
  const { t } = useTranslation();
  const initial = repeaters.filter((node) => node.favorited).slice(0, 5);
  const pool = initial.length > 0 ? initial : repeaters.slice(0, 5);
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(pool.map((node) => node.node_id)),
  );
  const [running, setRunning] = useState(false);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const [stoppedEarly, setStoppedEarly] = useState(false);
  const [attempts, setAttempts] = useState<Record<number, 'pending' | 'success' | 'failure'>>({});
  const runningRef = useRef(false);
  const cancelledRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  const settleResolveRef = useRef<(() => void) | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const cancelPendingSettle = () => {
    if (settleTimerRef.current != null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    const resolve = settleResolveRef.current;
    settleResolveRef.current = null;
    resolve?.();
  };

  useEffect(
    () => () => {
      cancelledRef.current = true;
      cancelPendingSettle();
    },
    [],
  );

  useEffect(() => {
    if (!isConnected && runningRef.current) {
      cancelledRef.current = true;
      cancelPendingSettle();
    }
  }, [isConnected]);

  const selectedRepeaters = repeaters
    .filter((node) => selected.has(node.node_id))
    .slice(0, MAX_REP_CHECK);
  const selectedCount = selectedRepeaters.length;

  const toggle = (nodeId: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else if (selectedCount < MAX_REP_CHECK) next.add(nodeId);
      return next;
    });
  };

  const start = async () => {
    if (runningRef.current || !isConnected) return;
    const ids = selectedRepeaters.map((node) => node.node_id);
    if (ids.length === 0) return;
    runningRef.current = true;
    cancelledRef.current = false;
    setRunning(true);
    setDone(false);
    setStoppedEarly(false);
    setAttempts({});
    try {
      for (const id of ids) {
        if (cancelledRef.current) break;
        setCurrentId(id);
        setAttempts((prev) => ({ ...prev, [id]: 'pending' }));
        let outcome: 'success' | 'failure' = 'failure';
        try {
          const ok = await onPing(id);
          if (ok === true) outcome = 'success';
        } catch {
          // catch-no-log-ok a failed trace is shown as missing/error in the result table
        }
        setAttempts((prev) => ({ ...prev, [id]: outcome }));
        if (cancelledRef.current) break;
        await new Promise<void>((resolve) => {
          settleResolveRef.current = resolve;
          settleTimerRef.current = window.setTimeout(() => {
            settleTimerRef.current = null;
            settleResolveRef.current = null;
            resolve();
          }, RESULT_SETTLE_MS);
        });
      }
    } finally {
      cancelPendingSettle();
      runningRef.current = false;
      setCurrentId(null);
      setRunning(false);
      if (cancelledRef.current) {
        setStoppedEarly(true);
        setDone(false);
      } else {
        setDone(true);
      }
    }
  };

  const stop = () => {
    cancelledRef.current = true;
    cancelPendingSettle();
  };

  const close = () => {
    stop();
    onClose();
  };
  useModalFocusTrap(panelRef, close);

  const label = (node: MeshNode) =>
    node.long_name?.trim() || node.short_name?.trim() || `0x${node.node_id.toString(16)}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="presentation"
      style={{ zIndex: 1300 }}
    >
      <div className="absolute inset-0 bg-black/60" aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('repeatersPanel.repCheckHeading')}
        className="bg-app-bg border-ink-700 shadow-level-3 relative flex max-h-[85vh] w-full max-w-2xl flex-col gap-3 overflow-hidden rounded-xl border p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-ink-100 text-base font-semibold">
              {t('repeatersPanel.repCheckHeading')}
            </h2>
            <p className="text-muted text-xs">{t('repeatersPanel.repCheckIntro')}</p>
          </div>
          <button
            type="button"
            onClick={close}
            className="border-ink-700 text-ink-200 hover:bg-ink-800 rounded border px-2 py-1 text-xs"
          >
            {t('common.close')}
          </button>
        </div>
        <p className="text-ink-300 text-xs" role="status">
          {running
            ? t('repeatersPanel.repCheckRunning', {
                current: currentId != null ? selectedLabel(repeaters, currentId) : '',
                count: selectedCount,
              })
            : stoppedEarly
              ? t('linkTest.statusCancelled')
              : done
                ? t('repeatersPanel.repCheckDone', { count: selectedCount })
                : t('repeatersPanel.repCheckPreflight', {
                    count: selectedCount,
                    max: MAX_REP_CHECK,
                  })}
        </p>
        <ul className="border-ink-800 max-h-56 overflow-y-auto rounded border p-2">
          {repeaters.map((node) => (
            <li key={node.node_id}>
              <label className="text-ink-200 flex items-center gap-2 py-0.5 text-xs">
                <input
                  type="checkbox"
                  checked={selected.has(node.node_id)}
                  disabled={
                    running || (!selected.has(node.node_id) && selectedCount >= MAX_REP_CHECK)
                  }
                  onChange={() => {
                    toggle(node.node_id);
                  }}
                />
                <span className="truncate">{label(node)}</span>
                {currentId === node.node_id && (
                  <span className="text-2xs text-orange-400">
                    {t('repeatersPanel.repCheckTracing')}
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
        {selectedCount > 0 && (
          <div className="border-ink-800 max-h-44 overflow-y-auto rounded border">
            <table className="w-full text-xs">
              <thead className="text-muted border-ink-800 border-b text-left">
                <tr>
                  <th className="px-2 py-1 font-medium">{t('repeatersPanel.columnName')}</th>
                  <th className="px-2 py-1 font-medium">{t('repeatersPanel.columnHops')}</th>
                  <th className="px-2 py-1 font-medium">{t('repeatersPanel.columnSnr')}</th>
                </tr>
              </thead>
              <tbody>
                {selectedRepeaters.map((node) => {
                  const trace = traceResults?.get(node.node_id);
                  const showTrace = attempts[node.node_id] === 'success' && trace != null;
                  return (
                    <tr key={node.node_id} className="border-ink-800 border-b last:border-b-0">
                      <td className="text-ink-200 max-w-[12rem] truncate px-2 py-1">
                        {label(node)}
                      </td>
                      <td className="text-ink-300 px-2 py-1 font-mono">
                        {showTrace ? meshcoreTracePathLenToHops(trace.pathLen) : '—'}
                      </td>
                      <td className="text-ink-300 px-2 py-1 font-mono">
                        {showTrace && Number.isFinite(trace.lastSnr)
                          ? `${trace.lastSnr.toFixed(1)} dB`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex justify-end gap-2">
          {running ? (
            <button
              type="button"
              onClick={stop}
              className="border-ink-700 text-ink-100 hover:bg-ink-800 rounded border px-3 py-1.5 text-xs"
            >
              {t('repeatersPanel.repCheckStop')}
            </button>
          ) : (
            <button
              type="button"
              disabled={!isConnected || selectedCount === 0}
              onClick={() => {
                void start();
              }}
              className="bg-brand-green text-app-bg rounded px-3 py-1.5 text-xs font-medium disabled:opacity-40"
            >
              {t('repeatersPanel.repCheckStart')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function selectedLabel(repeaters: readonly MeshNode[], id: number): string {
  const node = repeaters.find((entry) => entry.node_id === id);
  return node?.long_name?.trim() || node?.short_name?.trim() || `0x${id.toString(16)}`;
}
