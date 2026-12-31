import { PARENT_HOVER_ATTR, X } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useModalFocusTrap } from '@/renderer/hooks/useModalFocusTrap';
import { useTroubleshooterActions } from '@/renderer/hooks/useTroubleshooterActions';
import {
  collectConnectionHostContext,
  type ConnectionHostContext,
} from '@/renderer/lib/connectionHostContext';
import {
  actionDetail,
  actionForFinding,
  diagnoseConnection,
  findingTitleParams,
  TROUBLESHOOTER_CAUSE_COPY,
  type TroubleshooterCauseId,
  type TroubleshooterFinding,
} from '@/renderer/lib/connectionTroubleshooter';
import { filterHelpTopicsByBrowseQuery } from '@/renderer/lib/helpTopicBrowseFilter';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import {
  analysisResultToAiMessages,
  logAnalyzeSummaryKey,
} from '@/renderer/lib/logAnalysisAiMessages';
import { analyzeLogs, type LogEntry } from '@/renderer/lib/logAnalyzer';
import {
  LOG_ANALYZER_CATEGORY_LABEL_KEYS,
  resolveLogAnalyzerRecommendationKey,
} from '@/renderer/lib/logAnalyzerI18n';
import { requestOpenSetting } from '@/renderer/lib/openSettingRequest';
import type { TroubleshootTab } from '@/renderer/lib/openTroubleshootRequest';
import type { Translate } from '@/renderer/lib/translateTypes';
import { resolveTroubleshooterPreflightTarget } from '@/renderer/lib/troubleshooterPreflightTarget';
import {
  topicMatchesGuideFamily,
  TROUBLESHOOT_GUIDE_FAMILIES,
  type TroubleshootGuideFamily,
} from '@/renderer/lib/troubleshootGuideFamilies';
import {
  aiReady,
  cancelSummary,
  dismissSummary,
  runSummary,
  useAiSummaryStore,
} from '@/renderer/stores/aiSummaryStore';
import {
  selectProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '@/renderer/stores/connectionDiagnosticsStore';
import { useConnectionStore } from '@/renderer/stores/connectionStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { useTroubleshootStore } from '@/renderer/stores/troubleshootStore';
import { getHelpTopic, helpTopicIdFromLogCategory, listHelpTopics } from '@/shared/helpTopics';
import { isMeshProtocol, type MeshProtocol } from '@/shared/meshProtocol';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConnectionFindingAction } from './ConnectionFindingAction';
import { HelpAiEnableNudge } from './HelpAiEnableNudge';
import { HelpTopicDocsLink } from './HelpTopicDocsLink';
import { Button } from './ui/Button';

function readUiProtocol(): MeshProtocol {
  try {
    const raw = localStorage.getItem('mesh-client:protocol');
    if (raw && isMeshProtocol(raw)) return raw;
  } catch {
    // catch-no-log-ok localStorage may throw in private mode
  }
  return 'meshtastic';
}

function tabButtonClass(active: boolean): string {
  return active
    ? 'border-brand-green text-bright-green border-b-2 px-3 py-2 text-sm font-medium'
    : 'text-ink-400 hover:text-ink-200 border-b-2 border-transparent px-3 py-2 text-sm';
}

export default function TroubleshootOverlay() {
  const { t, i18n } = useTranslation();
  const parentIconTrigger = useParentIconTrigger();
  const open = useTroubleshootStore((s) => s.open);
  const tab = useTroubleshootStore((s) => s.tab);
  const focusTopicId = useTroubleshootStore((s) => s.focusTopicId);
  const storeProtocol = useTroubleshootStore((s) => s.protocol);
  const closeTroubleshoot = useTroubleshootStore((s) => s.closeTroubleshoot);
  const openTroubleshoot = useTroubleshootStore((s) => s.openTroubleshoot);
  const protocol = storeProtocol ?? readUiProtocol();
  const dialogRef = useRef<HTMLDivElement>(null);

  const diagnostics = useConnectionDiagnosticsStore((s) =>
    selectProtocolConnectionDiagnostics(s, protocol),
  );
  const actions = useTroubleshooterActions(protocol);
  const [checkedHost, setHost] = useState<ConnectionHostContext | null>(null);
  const host = checkedHost?.protocol === protocol ? checkedHost : null;
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [logSnapshotReady, setLogSnapshotReady] = useState(false);
  const [browseQuery, setBrowseQuery] = useState('');
  const [guideFamily, setGuideFamily] = useState<TroubleshootGuideFamily | null>(null);
  const [guideStep, setGuideStep] = useState<'pick' | 'results'>('pick');
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [actionFailed, setActionFailed] = useState(false);
  const visitRef = useRef(0);
  const actionVisitRef = useRef(0);

  const identities = useIdentityStore((s) => s.identities);
  const rfConnected = useConnectionStore((s) =>
    Object.entries(s.connections).some(([identityId, conn]) => {
      const record = identities[identityId];
      if (record?.protocol.type !== protocol) return false;
      return conn.status === 'connected' || conn.status === 'configured';
    }),
  );

  const closeSettingsAndOpenAi = useCallback(() => {
    closeTroubleshoot();
    requestOpenSetting({ slot: 'App', id: 'app.aiProvider' });
  }, [closeTroubleshoot]);

  useModalFocusTrap(dialogRef, closeTroubleshoot, { enabled: open });

  const aiEnabled = useAiSummaryStore((s) => s.status?.enabled ?? s.cachedEnabled);
  const aiStatus = useAiSummaryStore((s) => s.status);
  const summaryKey = logAnalyzeSummaryKey(protocol);
  const aiSummary = useAiSummaryStore((s) => s.summaries[summaryKey]);
  const canAiSummarize = aiReady(aiStatus);

  useEffect(() => {
    if (!open) return undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset overlay snapshot when a new visit opens
    setOnline(typeof navigator === 'undefined' ? true : navigator.onLine);
    setActionFailed(false);
    setLogEntries([]);
    setLogSnapshotReady(false);
    setHost(null);
    setGuideFamily(null);
    setGuideStep('pick');
    visitRef.current += 1;
    const onOnline = () => {
      setOnline(true);
    };
    const onOffline = () => {
      setOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const visit = visitRef.current;
    const target = resolveTroubleshooterPreflightTarget(protocol);
    const targetTransport = target?.transport ?? null;
    const hasProblemToExplain =
      targetTransport !== 'ble' ||
      diagnostics.lastFailure !== null ||
      diagnostics.reconnect !== null;
    let cancelled = false;
    if (!rfConnected && hasProblemToExplain) {
      void collectConnectionHostContext({
        protocol,
        transport: targetTransport,
        platform: window.electronAPI.getPlatform(),
        peripheralId: target?.peripheralId,
      }).then((ctx) => {
        if (!cancelled && visit === visitRef.current) setHost(ctx);
      });
    }
    void window.electronAPI.log
      .getRecentLines()
      .then((lines) => {
        if (!cancelled && visit === visitRef.current) {
          setLogEntries(lines);
          setLogSnapshotReady(true);
        }
      })
      .catch((err: unknown) => {
        console.debug('[renderer/components/TroubleshootOverlay] getRecentLines failed:', err);
        if (!cancelled && visit === visitRef.current) {
          setLogEntries([]);
          setLogSnapshotReady(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, protocol, rfConnected, diagnostics.lastFailure, diagnostics.reconnect]);

  const findings = useMemo(
    () =>
      diagnoseConnection({ diagnostics, connected: rfConnected, host: rfConnected ? null : host }),
    [diagnostics, rfConnected, host],
  );

  const logResult = useMemo(
    () => (logSnapshotReady ? analyzeLogs(logEntries, protocol) : analyzeLogs([], protocol)),
    [logEntries, logSnapshotReady, protocol],
  );

  const topics = useMemo(() => listHelpTopics(), []);
  const filteredTopics = useMemo(
    () =>
      filterHelpTopicsByBrowseQuery(
        topics,
        browseQuery,
        (id) => topicTitle(id, t),
        (key) => t(key),
        focusTopicId,
      ),
    [topics, browseQuery, focusTopicId, t],
  );

  const guideRelatedTopics = useMemo(() => {
    if (!guideFamily) return [];
    return topics.filter((topic) => topicMatchesGuideFamily(topic.id, guideFamily)).slice(0, 8);
  }, [topics, guideFamily]);

  const setTab = useCallback(
    (next: TroubleshootTab) => {
      openTroubleshoot({ tab: next, protocol, topicId: focusTopicId ?? undefined });
    },
    [openTroubleshoot, protocol, focusTopicId],
  );

  const runFindingAction = useCallback(
    async (finding: TroubleshooterFinding) => {
      const id = actionForFinding(finding, protocol);
      const handler = id ? actions[id] : undefined;
      if (!handler) return;
      setActionFailed(false);
      const visit = visitRef.current;
      actionVisitRef.current = visit;
      try {
        await handler(actionDetail(finding), finding.peripheralId);
      } catch (err) {
        console.debug('[renderer/components/TroubleshootOverlay] action failed:', err);
        if (actionVisitRef.current === visitRef.current) setActionFailed(true);
      }
    },
    [actions, protocol],
  );

  const runAi = useCallback(() => {
    if (!canAiSummarize || !logSnapshotReady || logResult.categories.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setOnline(false);
      return;
    }
    void runSummary(summaryKey, {
      requestId: crypto.randomUUID(),
      conversationLabel: t('logAnalyzeModal.aiConversationLabel', { protocol }),
      protocol,
      surface: 'log',
      locale: i18n.language || 'en',
      messages: analysisResultToAiMessages(logResult, t),
      scope: { kind: 'loaded' },
    });
  }, [canAiSummarize, i18n.language, logResult, logSnapshotReady, protocol, summaryKey, t]);

  if (!open) return null;

  return (
    <div
      // z-[1250]: above Log Analyze (1200) and Log panel (1100); below incoming-call ring (1300).
      className="bg-deep-black/70 fixed inset-0 z-[1250] flex items-center justify-center p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeTroubleshoot();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="troubleshoot-overlay-title"
        className="bg-deep-black border-ink-600 shadow-level-4 rounded-modal flex max-h-[90vh] w-full max-w-2xl flex-col border"
      >
        <div className="border-ink-700 flex items-center justify-between border-b px-4 py-3">
          <h2 id="troubleshoot-overlay-title" className="text-ink-100 text-base font-semibold">
            {t('help.panelTitle')}
          </h2>
          <button
            type="button"
            className="text-ink-400 hover:text-ink-100 rounded p-1"
            aria-label={t('help.panelCloseAria')}
            onClick={closeTroubleshoot}
            {...{ [PARENT_HOVER_ATTR]: true }}
          >
            <X className="h-5 w-5" trigger={parentIconTrigger} />
          </button>
        </div>

        <div className="border-ink-700 flex gap-1 border-b px-2" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'now'}
            className={tabButtonClass(tab === 'now')}
            onClick={() => {
              setTab('now');
            }}
          >
            {t('help.tabNow')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'browse'}
            className={tabButtonClass(tab === 'browse')}
            onClick={() => {
              setTab('browse');
            }}
          >
            {t('help.tabBrowse')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'guide'}
            className={tabButtonClass(tab === 'guide')}
            onClick={() => {
              setTab('guide');
            }}
          >
            {t('help.tabGuide')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'ai'}
            className={tabButtonClass(tab === 'ai')}
            onClick={() => {
              setTab('ai');
            }}
          >
            {t('help.tabAi')}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {tab === 'now' ? (
            <div className="space-y-4">
              {findings.length === 0 && logResult.categories.length === 0 ? (
                <p className="text-muted text-sm">{t('help.nowEmpty')}</p>
              ) : null}
              {findings.map((f) => (
                <div key={f.id} className="border-ink-700 rounded-card border p-3">
                  <p className="text-ink-200 text-sm font-medium">
                    {t(asAppTranslationKey(f.titleKey), findingTitleParams(f))}
                  </p>
                  <p className="text-ink-400 mt-1 text-sm">{t(asAppTranslationKey(f.fixKey))}</p>
                  <ConnectionFindingAction
                    finding={f}
                    protocol={protocol}
                    actions={actions}
                    onRun={() => void runFindingAction(f)}
                  />
                </div>
              ))}
              {logResult.categories.slice(0, 6).map((cat) => (
                <div key={cat.id} className="border-ink-700 rounded-card border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-ink-200 text-sm font-medium">
                      {t(asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat.id] ?? cat.id))}
                    </p>
                    <HelpTopicDocsLink topicId={helpTopicIdFromLogCategory(cat.id)} />
                  </div>
                  <p className="text-ink-400 mt-1 text-sm">
                    {t(
                      asAppTranslationKey(
                        resolveLogAnalyzerRecommendationKey(cat.recommendationGroup),
                      ),
                    )}
                  </p>
                </div>
              ))}
              {actionFailed ? (
                <p role="alert" className="text-ink-400 text-sm">
                  {t('connectionTroubleshooter.actionFailed')}
                </p>
              ) : null}
              {!aiEnabled ? (
                <HelpAiEnableNudge variant="inline" onBeforeOpenAiSettings={closeTroubleshoot} />
              ) : null}
            </div>
          ) : null}

          {tab === 'browse' ? (
            <div className="space-y-3">
              <input
                type="search"
                value={browseQuery}
                onChange={(e) => {
                  setBrowseQuery(e.target.value);
                }}
                placeholder={t('help.browseSearchPlaceholder')}
                aria-label={t('help.browseSearchPlaceholder')}
                className="border-ink-600 bg-ink-900 text-ink-100 focus:border-brand-green w-full rounded border px-3 py-2 text-sm"
              />
              {filteredTopics.length === 0 ? (
                <p className="text-muted text-sm">{t('help.browseEmpty')}</p>
              ) : (
                <ul className="space-y-2">
                  {filteredTopics.map((topic) => (
                    <li
                      key={topic.id}
                      className={`border-ink-700 rounded-card border p-3 ${
                        focusTopicId === topic.id ? 'border-brand-green' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-ink-200 text-sm font-medium">
                          {topicTitle(topic.id, t)}
                        </p>
                        <HelpTopicDocsLink topicId={topic.id} />
                      </div>
                      <p className="text-muted mt-1 font-mono text-xs">{topic.id}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {tab === 'guide' ? (
            <div className="space-y-4">
              <p className="text-ink-400 text-sm">{t('help.guideIntro')}</p>
              {guideStep === 'pick' ? (
                <div className="space-y-3">
                  <p className="text-ink-200 text-sm font-medium">{t('help.guideFamilyHeading')}</p>
                  <ul className="space-y-2">
                    {TROUBLESHOOT_GUIDE_FAMILIES.map((family) => (
                      <li key={family}>
                        <button
                          type="button"
                          className={`border-ink-700 hover:border-brand-green rounded-card w-full border p-3 text-left text-sm ${
                            guideFamily === family
                              ? 'border-brand-green text-ink-100'
                              : 'text-ink-300'
                          }`}
                          aria-pressed={guideFamily === family}
                          onClick={() => {
                            setGuideFamily(family);
                          }}
                        >
                          {t(`help.guideFamilies.${family}`)}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <Button
                    variant="primary"
                    disabled={guideFamily === null}
                    aria-label={t('help.guideContinueAria')}
                    onClick={() => {
                      setGuideStep('results');
                    }}
                  >
                    {t('help.guideContinue')}
                  </Button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setGuideStep('pick');
                      }}
                    >
                      {t('help.guideBack')}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setTab('now');
                      }}
                    >
                      {t('help.guideOpenAnalyze')}
                    </Button>
                  </div>
                  <p className="text-ink-200 text-sm font-medium">
                    {t('help.guideResultsHeading')}
                  </p>
                  {findings.length === 0 && logResult.categories.length === 0 ? (
                    <p className="text-muted text-sm">{t('help.guideEmpty')}</p>
                  ) : null}
                  {findings.map((f) => (
                    <div key={f.id} className="border-ink-700 rounded-card border p-3">
                      <p className="text-ink-200 text-sm font-medium">
                        {t(asAppTranslationKey(f.titleKey), findingTitleParams(f))}
                      </p>
                      <p className="text-ink-400 mt-1 text-sm">
                        {t(asAppTranslationKey(f.fixKey))}
                      </p>
                      <ConnectionFindingAction
                        finding={f}
                        protocol={protocol}
                        actions={actions}
                        onRun={() => void runFindingAction(f)}
                      />
                    </div>
                  ))}
                  {logResult.categories.slice(0, 6).map((cat) => (
                    <div key={cat.id} className="border-ink-700 rounded-card border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-ink-200 text-sm font-medium">
                          {t(
                            asAppTranslationKey(LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat.id] ?? cat.id),
                          )}
                        </p>
                        <HelpTopicDocsLink topicId={helpTopicIdFromLogCategory(cat.id)} />
                      </div>
                      <p className="text-ink-400 mt-1 text-sm">
                        {t(
                          asAppTranslationKey(
                            resolveLogAnalyzerRecommendationKey(cat.recommendationGroup),
                          ),
                        )}
                      </p>
                    </div>
                  ))}
                  {guideRelatedTopics.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-ink-200 text-sm font-medium">
                        {t('help.guideBrowseHint')}
                      </p>
                      <ul className="space-y-2">
                        {guideRelatedTopics.map((topic) => (
                          <li key={topic.id} className="border-ink-700 rounded-card border p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-ink-200 text-sm font-medium">
                                {topicTitle(topic.id, t)}
                              </p>
                              <HelpTopicDocsLink topicId={topic.id} />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'ai' ? (
            <div className="space-y-3">
              {!aiEnabled ? (
                <HelpAiEnableNudge variant="panel" onBeforeOpenAiSettings={closeTroubleshoot} />
              ) : !canAiSummarize ? (
                <Button
                  size="sm"
                  aria-label={
                    aiStatus?.engine
                      ? t('logAnalyzeModal.aiFixEngine')
                      : t('logAnalyzeModal.aiSetup')
                  }
                  onClick={closeSettingsAndOpenAi}
                >
                  {aiStatus?.engine
                    ? t('logAnalyzeModal.aiFixEngine')
                    : t('logAnalyzeModal.aiSetup')}
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    aria-label={t('logAnalyzeModal.aiAnalyze')}
                    disabled={
                      !online ||
                      !logSnapshotReady ||
                      logResult.categories.length === 0 ||
                      aiSummary?.streaming === true
                    }
                    title={
                      !logSnapshotReady || logResult.categories.length === 0
                        ? t('logAnalyzeModal.aiNeedsFindings')
                        : online
                          ? t('logAnalyzeModal.aiPrivacyHint')
                          : t('logAnalyzeModal.aiNeedsNetwork')
                    }
                    onClick={runAi}
                  >
                    {t('logAnalyzeModal.aiAnalyze')}
                  </Button>
                  <p className="text-muted text-xs">{t('logAnalyzeModal.aiPrivacyHint')}</p>
                  {aiSummary ? (
                    <section
                      className="border-ink-700 bg-deep-black rounded-lg border p-3 text-sm"
                      aria-label={t('logAnalyzeModal.aiResultHeading')}
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-ink-100 font-semibold">
                          {t('logAnalyzeModal.aiResultHeading')}
                        </h3>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            aria-label={t('common.cancel')}
                            disabled={!aiSummary.streaming}
                            onClick={() => {
                              cancelSummary(summaryKey);
                            }}
                          >
                            {t('common.cancel')}
                          </Button>
                          <Button
                            size="sm"
                            aria-label={t('common.dismiss')}
                            onClick={() => {
                              dismissSummary(summaryKey);
                            }}
                          >
                            {t('common.dismiss')}
                          </Button>
                        </div>
                      </div>
                      <p className="text-ink-300 whitespace-pre-wrap">
                        {aiSummary.error
                          ? t(`aiSummary.error.${aiSummary.error}`)
                          : aiSummary.text ||
                            (aiSummary.streaming ? t('logAnalyzeModal.aiWorking') : '')}
                      </p>
                      {aiSummary.truncated ? (
                        <p className="mt-2 text-xs text-orange-300">{t('aiSummary.truncated')}</p>
                      ) : null}
                      {!aiSummary.streaming && !aiSummary.error ? (
                        <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1">
                          {[
                            ...new Set(
                              logResult.categories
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
                    </section>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function topicTitle(id: string, t: Translate): string {
  if (id.startsWith('log:')) {
    const cat = id.slice(4);
    const key = LOG_ANALYZER_CATEGORY_LABEL_KEYS[cat];
    return key ? t(asAppTranslationKey(key)) : id;
  }
  const copy = TROUBLESHOOTER_CAUSE_COPY[id as TroubleshooterCauseId];
  if (copy) return t(asAppTranslationKey(copy.titleKey));
  const symptomKey = `help.symptoms.${id}`;
  const symptom = t(asAppTranslationKey(symptomKey));
  return symptom !== symptomKey ? symptom : id;
}
