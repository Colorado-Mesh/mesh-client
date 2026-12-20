import { PARENT_HOVER_ATTR, X } from 'lucide-react-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import {
  analysisResultToAiMessages,
  logAnalyzeSummaryKey,
} from '@/renderer/lib/logAnalysisAiMessages';
import { buildLogAnalysisReport } from '@/renderer/lib/logAnalysisReport';
import { requestOpenSetting } from '@/renderer/lib/openSettingRequest';
import { requestOpenTroubleshoot } from '@/renderer/lib/openTroubleshootRequest';
import type { Translate } from '@/renderer/lib/translateTypes';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import {
  aiReady,
  cancelSummary,
  dismissSummary,
  runSummary,
  useAiSummaryStore,
} from '@/renderer/stores/aiSummaryStore';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';
import { troubleshootingDocsUrl } from '@/shared/docsSite';
import { getHelpTopic, helpTopicIdFromLogCategory } from '@/shared/helpTopics';

import { asAppTranslationKey } from '../lib/i18nKeys';
import {
  analyzeLogs,
  dedupeRecommendations,
  formatTimeRange,
  type LogEntry,
} from '../lib/logAnalyzer';
import {
  LOG_ANALYZER_CATEGORY_LABEL_KEYS,
  resolveLogAnalyzerRecommendationKey,
} from '../lib/logAnalyzerI18n';
import type { MeshProtocol } from '../lib/types';
import { HelpAiEnableNudge } from './HelpAiEnableNudge';
import { HelpTopicDocsLink } from './HelpTopicDocsLink';
import { Button } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';

export interface LogAnalyzeModalProps {
  isOpen: boolean;
  onClose: () => void;
  entries: LogEntry[];
  /** Active radio protocol; entries may carry an owning `protocol` field from the log service. */
  protocol: MeshProtocol;
}

function formatLogTimeAgo(ts: number, t: Translate) {
  const diffMs = Date.now() - ts;
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMs / 3600000);
  const diffDay = Math.floor(diffMs / 86400000);

  if (diffMin < 1) return t('common.justNow');
  if (diffMin < 60) return t('common.minutesAgo', { count: diffMin });
  if (diffHr < 24) return t('common.hoursAgo', { count: diffHr });
  return t('common.daysAgo', { count: diffDay });
}

export default function LogAnalyzeModal({
  isOpen,
  onClose,
  entries,
  protocol,
}: LogAnalyzeModalProps) {
  const { t, i18n } = useTranslation();
  const parentIconTrigger = useParentIconTrigger();
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const dialogRef = useRef<HTMLDivElement>(null);
  const summaryKey = logAnalyzeSummaryKey(protocol);
  const aiEnabled = useAiSummaryStore((s) => s.status?.enabled ?? s.cachedEnabled);
  const aiStatus = useAiSummaryStore((s) => s.status);
  const aiSummary = useAiSummaryStore((s) => s.summaries[summaryKey]);
  const canAiSummarize = aiReady(aiStatus);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const [aiCopyError, setAiCopyError] = useState(false);
  const result = useMemo(() => analyzeLogs(entries, protocol), [entries, protocol]);
  const timeRange = formatTimeRange(result.oldestTs, result.newestTs, use24HourTime);
  const dedupedRecs = dedupeRecommendations(result.categories);
  const docsUrl = troubleshootingDocsUrl(protocol);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      setOnline(navigator.onLine);
    };
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    sync();
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    // Only cancel an in-flight stream on close. Completed triage stays so Troubleshoot
    // (same summary key) can show it after "Open in Troubleshoot".
    return () => {
      const current = useAiSummaryStore.getState().summaries[summaryKey];
      if (current?.streaming) cancelSummary(summaryKey);
    };
  }, [isOpen, summaryKey]);

  const hasFindings = result.categories.length > 0;

  const runAiAnalysis = () => {
    if (!canAiSummarize || !online || !hasFindings) return;
    const messages = analysisResultToAiMessages(result, t);
    void runSummary(summaryKey, {
      requestId: crypto.randomUUID(),
      conversationLabel: t('logAnalyzeModal.aiConversationLabel', { protocol }),
      protocol,
      surface: 'log',
      locale: i18n.language || 'en',
      messages,
      scope: { kind: 'loaded' },
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    const root = dialogRef.current;
    if (!root) return;
    const getFocusables = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary',
        ),
      ).filter((el) => el.offsetParent !== null || root.contains(el));
    getFocusables()[0]?.focus();
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const focusables = getFocusables();
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    root.addEventListener('keydown', onTab);
    return () => {
      root.removeEventListener('keydown', onTab);
    };
  }, [isOpen]);

  const copyReport = async () => {
    setCopyStatus('copying');
    try {
      await writeClipboardText(buildLogAnalysisReport(result, protocol, t));
      setCopyStatus('copied');
    } catch (error) {
      console.warn('mcL0432 [LogAnalyzeModal] copy report failed ' + errLikeToLogString(error));
      setCopyStatus('failed');
    }
  };

  if (!isOpen) return null;

  const severityColor = (sev: 'error' | 'warning' | 'info') => {
    if (sev === 'error') return 'text-red-400';
    if (sev === 'warning') return 'text-orange-400';
    return 'text-indigo-400';
  };

  const severityBadge = (sev: 'error' | 'warning' | 'info') => {
    if (sev === 'error') return 'bg-red-400/20 text-red-400';
    if (sev === 'warning') return 'bg-orange-400/20 text-orange-400';
    return 'bg-indigo-400/20 text-indigo-400';
  };

  const severityLabel = (sev: 'error' | 'warning' | 'info') => {
    if (sev === 'error') return t('common.error');
    if (sev === 'warning') return t('common.warning');
    return t('logAnalyzeModal.severityInfo');
  };

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center p-4">
      <button
        type="button"
        aria-label={t('aria.closeDialog')}
        className="absolute inset-0 cursor-pointer border-0 bg-black/50 p-0 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="log-analyze-title"
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-700 relative z-10 flex max-h-[80vh] w-full max-w-2xl flex-col border"
      >
        <div className="border-ink-700 flex shrink-0 items-center justify-between border-b px-5 py-4">
          <h2 id="log-analyze-title" className="text-ink-100 text-lg font-semibold">
            {t('logAnalyzeModal.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('aria.closeDialog')}
            {...{ [PARENT_HOVER_ATTR]: '' }}
            className="hover:bg-secondary-dark text-muted hover:text-ink-200 rounded-lg p-1.5 transition-colors"
          >
            <X aria-hidden className="h-5 w-5" trigger={parentIconTrigger} size={20} />
          </button>
        </div>

        <div className="border-ink-700 shrink-0 border-b px-5 py-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-400">
              {t('logAnalyzeModal.totalEntries', {
                count: result.totalEntries.toLocaleString(),
              })}
              {result.errorCount > 0 ? (
                <span className={severityColor('error')}>
                  {' · '}
                  {t('logAnalyzeModal.errorsShort', { count: result.errorCount })}
                </span>
              ) : null}
              {result.warningCount > 0 ? (
                <span className={severityColor('warning')}>
                  {' · '}
                  {t('logAnalyzeModal.warningsShort', { count: result.warningCount })}
                </span>
              ) : null}
            </span>
            <span className="text-muted">{timeRange}</span>
          </div>
          <p className="text-muted mt-2 text-xs leading-snug">
            {t('logAnalyzeModal.protocolNote')}
          </p>
          {result.ignoredOtherProtocol > 0 ? (
            <p className="text-muted mt-1 text-xs">
              {t('logAnalyzeModal.ignoredOtherProtocol', {
                count: result.ignoredOtherProtocol,
              })}
            </p>
          ) : null}
          <p className="text-muted mt-1 text-xs">{t('logAnalyzeModal.historyNote')}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label={t('logAnalyzeModal.copyReport')}
              disabled={copyStatus === 'copying' || result.totalEntries === 0}
              onClick={() => {
                void copyReport();
              }}
              className="border-ink-600 bg-ink-800 text-ink-200 hover:bg-ink-700 rounded border px-3 py-1.5 text-xs disabled:opacity-50"
            >
              {t('logAnalyzeModal.copyReport')}
            </button>
            {aiEnabled ? (
              canAiSummarize ? (
                <Button
                  size="sm"
                  aria-label={t('logAnalyzeModal.aiAnalyze')}
                  disabled={!online || !hasFindings || aiSummary?.streaming === true}
                  title={
                    !hasFindings
                      ? t('logAnalyzeModal.aiNeedsFindings')
                      : online
                        ? t('logAnalyzeModal.aiPrivacyHint')
                        : t('logAnalyzeModal.aiNeedsNetwork')
                  }
                  onClick={runAiAnalysis}
                >
                  {t('logAnalyzeModal.aiAnalyze')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  aria-label={
                    aiStatus?.engine
                      ? t('logAnalyzeModal.aiFixEngine')
                      : t('logAnalyzeModal.aiSetup')
                  }
                  onClick={() => {
                    onClose();
                    requestOpenSetting({ slot: 'App', id: 'app.aiProvider' });
                  }}
                >
                  {aiStatus?.engine
                    ? t('logAnalyzeModal.aiFixEngine')
                    : t('logAnalyzeModal.aiSetup')}
                </Button>
              )
            ) : null}
            <Button
              size="sm"
              aria-label={t('help.openInTroubleshoot')}
              onClick={() => {
                onClose();
                requestOpenTroubleshoot({ tab: 'now', protocol });
              }}
            >
              {t('help.openInTroubleshoot')}
            </Button>
            <DocsSiteLink
              href={docsUrl}
              labelKey="logAnalyzeModal.troubleshootingDocs"
              aria-label={t('logAnalyzeModal.troubleshootingDocs')}
            />
            {copyStatus === 'copied' && (
              <span role="status" className="text-ink-300 text-xs">
                {t('logAnalyzeModal.copySuccess')}
              </span>
            )}
            {copyStatus === 'failed' && (
              <span role="alert" className="text-xs text-red-400">
                {t('logAnalyzeModal.copyFailure')}
              </span>
            )}
          </div>
          {!aiEnabled ? <HelpAiEnableNudge variant="inline" /> : null}
          <p className="text-muted mt-1 text-xs">{t('logAnalyzeModal.copyHint')}</p>
          {aiEnabled && canAiSummarize && !online ? (
            <p className="text-muted mt-1 text-xs">{t('logAnalyzeModal.aiNeedsNetwork')}</p>
          ) : null}
          {aiEnabled && canAiSummarize ? (
            <p className="text-muted mt-1 text-xs">{t('logAnalyzeModal.aiPrivacyHint')}</p>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {result.categories.length === 0 ? (
            <p className="text-muted py-8 text-center">{t('logAnalyzeModal.emptyState')}</p>
          ) : (
            <div className="space-y-2">
              {result.categories.map((cat) => (
                <div key={cat.id} className="bg-secondary-dark/50 space-y-1 rounded-lg px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="text-ink-200 text-sm">
                        {t(asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat.id]))}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${severityBadge(cat.severity)}`}
                      >
                        {severityLabel(cat.severity)}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <HelpTopicDocsLink topicId={helpTopicIdFromLogCategory(cat.id)} />
                      <span className="text-ink-300 font-mono text-sm">{cat.count}</span>
                      <span className="text-muted text-xs">{formatLogTimeAgo(cat.lastTs, t)}</span>
                    </div>
                  </div>
                  {cat.lastMessage ? (
                    <p
                      className="text-muted pl-0.5 font-mono text-xs break-all"
                      title={cat.lastMessage}
                    >
                      {t('logAnalyzeModal.lastMessagePrefix')} {cat.lastMessage}
                    </p>
                  ) : null}
                  <details className="pt-1 text-xs">
                    <summary className="text-ink-200 cursor-pointer rounded py-1 focus-visible:outline-2 focus-visible:outline-offset-2">
                      {t('logAnalyzeModal.evidence', {
                        category: t(asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat.id])),
                      })}
                    </summary>
                    <p className="text-muted my-2">
                      {t('logAnalyzeModal.evidenceShown', {
                        shown: Math.min(cat.count, 20),
                        total: cat.count,
                      })}
                    </p>
                    <ol
                      className="max-h-64 space-y-2 overflow-y-auto"
                      aria-label={t('logAnalyzeModal.evidence', {
                        category: t(asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat.id])),
                      })}
                    >
                      {cat.entries.slice(0, 20).map((entry, index) => (
                        <li
                          key={index}
                          className="border-ink-600 text-ink-300 border-l-2 pl-2 font-mono"
                        >
                          <div className="break-all">
                            <time dateTime={new Date(entry.ts).toISOString()}>
                              {new Date(entry.ts).toLocaleString(undefined, {
                                hour12: !use24HourTime,
                              })}
                            </time>
                            {' · '}
                            {entry.level}
                            {' · '}
                            {entry.source}
                            {entry.protocol ? ` · ${entry.protocol}` : null}
                          </div>
                          <p className="mt-1 break-all whitespace-pre-wrap">{entry.message}</p>
                        </li>
                      ))}
                    </ol>
                  </details>
                </div>
              ))}
            </div>
          )}

          {result.categories.length > 0 && (
            <div className="border-ink-700 mt-4 border-t pt-4">
              <h3 className="text-muted mb-2 text-xs">
                {t('logAnalyzeModal.recommendationsHeading')}
              </h3>
              <ul className="space-y-1.5">
                {dedupedRecs.map((row) => (
                  <li
                    key={row.recommendationGroup}
                    className="text-ink-300 flex items-start gap-2 text-sm"
                  >
                    <span className={`${severityColor(row.severity)} mt-0.5`}>•</span>
                    <span>
                      {t(
                        asAppTranslationKey(
                          resolveLogAnalyzerRecommendationKey(row.recommendationGroup),
                        ),
                      )}
                      {row.categoryIds.length > 1 ? (
                        <span className="text-muted mt-0.5 block text-xs">
                          {t('logAnalyzeModal.appliesToCategories', {
                            labels: row.categoryIds
                              .map((id) =>
                                t(asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[id])),
                              )
                              .join(', '),
                          })}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {aiSummary ? (
            <section
              className="border-ink-700 bg-deep-black mt-4 rounded-lg border p-3 text-sm"
              aria-label={t('logAnalyzeModal.aiResultHeading')}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-ink-100 font-semibold">
                  {t('logAnalyzeModal.aiResultHeading')}
                </h3>
                <span className="text-muted text-xs">
                  {aiSummary.disclosure
                    ? t('aiSummary.sentTo', { host: aiSummary.disclosure })
                    : t('aiSummary.onDevice')}
                </span>
              </div>
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="text-ink-100 my-2 whitespace-pre-wrap"
              >
                {aiSummary.error
                  ? t(`aiSummary.error.${aiSummary.error}`)
                  : aiSummary.text ||
                    (aiSummary.phase === 'queued'
                      ? t('aiSummary.queued')
                      : aiSummary.phase === 'loadingModel'
                        ? t('aiSummary.loadingModel')
                        : t('logAnalyzeModal.aiWorking'))}
              </div>
              {aiSummary.truncated ? (
                <p className="mb-2 text-xs text-orange-300">{t('aiSummary.truncated')}</p>
              ) : null}
              {!aiSummary.streaming && !aiSummary.error ? (
                <ul className="mb-2 flex flex-wrap gap-x-3 gap-y-1">
                  {[
                    ...new Set(
                      result.categories
                        .map((cat) => helpTopicIdFromLogCategory(cat.id))
                        .filter((id) => getHelpTopic(id)),
                    ),
                  ].map((topicId) => (
                    <li key={topicId}>
                      <HelpTopicDocsLink topicId={topicId} />
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-muted text-xs">{t('logAnalyzeModal.aiVerify')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  aria-label={t('aiSummary.copy')}
                  disabled={aiSummary.streaming || !!aiSummary.error || !aiSummary.text.trim()}
                  onClick={() => {
                    void writeClipboardText(aiSummary.text).then(
                      () => {
                        setAiCopyError(false);
                      },
                      () => {
                        setAiCopyError(true);
                      },
                    );
                  }}
                >
                  {t('aiSummary.copy')}
                </Button>
                {aiSummary.streaming ? (
                  <Button
                    size="sm"
                    aria-label={t('aiSummary.cancel')}
                    onClick={() => {
                      cancelSummary(summaryKey);
                    }}
                  >
                    {t('aiSummary.cancel')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    aria-label={t('aiSummary.regenerate')}
                    disabled={!online || !canAiSummarize}
                    onClick={runAiAnalysis}
                  >
                    {t('aiSummary.regenerate')}
                  </Button>
                )}
                <Button
                  size="sm"
                  aria-label={t('aiSummary.dismiss')}
                  onClick={() => {
                    dismissSummary(summaryKey);
                  }}
                >
                  {t('aiSummary.dismiss')}
                </Button>
              </div>
              {aiCopyError ? (
                <p role="alert" className="mt-1 text-xs text-red-400">
                  {t('aiSummary.copyFailed')}
                </p>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
