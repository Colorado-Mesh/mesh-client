import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatRelativeOrIsoDate } from '@/renderer/lib/formatRelativeOrIsoDate';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import { translateMeshcoreUserMessage } from '@/renderer/lib/meshcore/meshcoreMessageI18n';
import type { MeshcoreMqttConnectFailure } from '@/renderer/lib/meshcoreMqttConnect';
import { parseMeshcoreIataTopicPrefix } from '@/renderer/lib/meshcoreMqttTopicPrefix';
import { meshcoreMqttUserFacingHint } from '@/renderer/lib/meshcoreMqttUserHint';
import { reconcileMeshcoreObserver } from '@/renderer/lib/meshcoreObserverEngine';
import {
  MESHCORE_OBSERVER_CHANGED_EVENT,
  meshcoreObserverProfileIdFromEvent,
} from '@/renderer/lib/meshcoreObserverFlags';
import {
  eligibleMeshcoreObserverAnalyzers,
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  type MeshcoreObserverAnalyzer,
  meshcoreObserverReady,
  type MeshcoreObserverSettings,
  saveMeshcoreObserverSettings,
} from '@/renderer/lib/meshcoreObserverSettings';
import type { MQTTStatus } from '@/renderer/lib/types';
import { useMeshcoreMqttFeedStatusStore } from '@/renderer/stores/meshcoreMqttFeedStatusStore';
import { useMeshcoreObserverStore } from '@/renderer/stores/meshcoreObserverStore';
import {
  MAX_MESHCORE_OBSERVER_ANALYZERS,
  type MeshcoreObserverState,
} from '@/shared/meshcoreObserver';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { ColoradoMeshIataWarning } from './ColoradoMeshIataWarning';
import { MeshcoreMqttIataSelect } from './MeshcoreMqttIataSelect';
import { Button } from './ui/Button';
import { CHECKBOX_CLASS } from './ui/formClasses';
import { Switch } from './ui/Switch';

/** How often the counters on screen are refreshed. */
const REFRESH_MS = 5 * MS_PER_SECOND;

/** The chat connection's area, unless it is only the test area. */
function areaFromChat(chatTopicPrefix: string): string {
  const parsed = parseMeshcoreIataTopicPrefix(chatTopicPrefix);
  return parsed.ok && parsed.segment !== 'test' ? parsed.normalized : '';
}

export interface MeshcoreObserverSectionProps {
  /** False while the Connection panel is parked hidden, which stops the counter refresh. */
  active: boolean;
  /** Topic prefix of the chat connection; its area is the first suggestion here. */
  chatTopicPrefix: string;
}

/** Built-in MeshCore observer: off by default, set up and watched from here. */
export function MeshcoreObserverSection({ active, chatTopicPrefix }: MeshcoreObserverSectionProps) {
  const { t, i18n } = useTranslation();
  const idBase = useId();
  const [settings, setSettings] = useState(loadMeshcoreObserverSettings);
  const [saveFailed, setSaveFailed] = useState(false);
  const [polled, setPolled] = useState<MeshcoreObserverState | null>(null);
  const phase = useMeshcoreObserverStore((s) => s.phase);
  const failures = useMeshcoreObserverStore((s) => s.failures);
  const connectionStatuses = useMeshcoreMqttFeedStatusStore((s) => s.statuses);
  const eligible = eligibleMeshcoreObserverAnalyzers(settings);
  const running = settings.enabled && eligible.length > 0 && phase === 'running';
  const live = running ? polled : null;

  useEffect(() => {
    const reload = (event: Event) => {
      setSettings(loadMeshcoreObserverSettings(meshcoreObserverProfileIdFromEvent(event)));
      setSaveFailed(false);
    };
    window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, reload);
    return () => {
      window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, reload);
    };
  }, []);

  useEffect(() => {
    if (!active || !running) return;
    let cancelled = false;
    const refresh = () => {
      window.electronAPI.mqtt
        .getMeshcoreObserverState()
        .then((state) => {
          if (!cancelled) setPolled(state);
        })
        .catch((e: unknown) => {
          console.debug('[MeshcoreObserverSection] refresh failed ' + errLikeToLogString(e));
        });
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active, running, connectionStatuses]);

  const save = (patch: Partial<MeshcoreObserverSettings>) => {
    const ok = saveMeshcoreObserverSettings({ ...settings, ...patch });
    setSaveFailed(!ok);
  };

  const analyzerName = ({ id }: MeshcoreObserverAnalyzer): string => {
    switch (id) {
      case 'letsmesh-us':
        return `${t('connectionPanel.meshcorePreset.letsmesh')} (${t('connectionPanel.letsMeshRegionUs')})`;
      case 'letsmesh-eu':
        return `${t('connectionPanel.meshcorePreset.letsmesh')} (${t('connectionPanel.letsMeshRegionEu')})`;
      case 'meshmapper':
        return t('connectionPanel.meshcorePreset.meshmapper');
      case 'coloradomesh':
        return `${t('connectionPanel.meshcorePreset.coloradomesh')} (${t('connectionPanel.meshcoreObserver.coloradoOnly')})`;
      case 'waev':
        return t('connectionPanel.meshcorePreset.waev');
      case 'meshatse':
        return t('connectionPanel.meshcorePreset.meshatse');
      case 'meshcoreca':
        return t('connectionPanel.meshcorePreset.meshcoreca');
      case 'eastmesh':
        return `${t('connectionPanel.meshcorePreset.eastmesh')} (${t('connectionPanel.meshcoreObserver.australiaOnly')})`;
      case 'rflab':
        return t('connectionPanel.meshcorePreset.rflab');
      case 'chimesh':
        return t('connectionPanel.meshcorePreset.chimesh');
    }
  };

  const statusText = (status: MQTTStatus): string => {
    switch (status) {
      case 'connected':
        return t('connectionPanel.meshcoreFeeds.statusConnected');
      case 'connecting':
        return t('connectionPanel.meshcoreFeeds.statusConnecting');
      case 'error':
        return t('connectionPanel.meshcoreFeeds.statusError');
      // A dropped line waits in reconnect backoff; show it as Reconnecting instead of Off/Connecting.
      default:
        return t('connectionPanel.meshcoreObserver.statusReconnecting');
    }
  };

  const failureText = ({ errorKey, message, params }: MeshcoreMqttConnectFailure): string =>
    errorKey
      ? t(asAppTranslationKey(errorKey), params ?? {})
      : translateMeshcoreUserMessage(t, meshcoreMqttUserFacingHint(message));

  const serverStatus = (analyzer: MeshcoreObserverAnalyzer): MQTTStatus | undefined =>
    live?.servers[analyzer.server];
  const connectedCount = eligible.filter(
    (analyzer) => serverStatus(analyzer) === 'connected',
  ).length;
  const anyConnected = connectedCount > 0;
  const allConnected = anyConnected && connectedCount === settings.analyzers.length;
  const isSharedServer = (analyzer: MeshcoreObserverAnalyzer): boolean =>
    live?.sharedServers?.includes(analyzer.server) === true;
  const canRetry =
    running &&
    eligible.some((analyzer) => {
      const status = serverStatus(analyzer);
      return (
        failures[analyzer.id] !== undefined ||
        status === 'error' ||
        (status === 'disconnected' && !isSharedServer(analyzer))
      );
    });

  const phaseText = (): string | null => {
    if (!meshcoreObserverReady(settings)) {
      return t('connectionPanel.meshcoreObserver.statusSetup');
    }
    if (!eligible.length) return null;
    switch (phase) {
      case 'radio':
        return t('connectionPanel.meshcoreObserver.statusRadio');
      case 'key':
        return t('connectionPanel.meshcoreObserver.statusKey');
      case 'running':
        if (allConnected) return t('connectionPanel.meshcoreObserver.statusSharing');
        if (anyConnected) {
          return t('connectionPanel.meshcoreObserver.statusSharingPartial', {
            connected: connectedCount,
            total: settings.analyzers.length,
          });
        }
        return t('connectionPanel.meshcoreObserver.statusConnecting');
      default:
        return null;
    }
  };

  const renderAnalyzer = (analyzer: MeshcoreObserverAnalyzer) => {
    const checked = settings.analyzers.includes(analyzer.id);
    const canShare = eligible.includes(analyzer);
    const failure = running && canShare ? failures[analyzer.id] : undefined;
    const status = failure ? 'error' : canShare ? serverStatus(analyzer) : undefined;
    const showColoradoIataWarning =
      analyzer.id === 'coloradomesh' && checked && settings.topicPrefix !== '' && !canShare;
    const failureId = `${idBase}-${analyzer.id}-failure`;
    const coloradoWarningId = `${idBase}-${analyzer.id}-iata-warning`;
    const describedBy =
      [failure ? failureId : null, showColoradoIataWarning ? coloradoWarningId : null]
        .filter((value): value is string => value !== null)
        .join(' ') || undefined;
    return (
      <div key={analyzer.id} className="space-y-0.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <label className="text-ink-300 flex cursor-pointer items-center gap-2 py-0.5 text-xs has-disabled:cursor-not-allowed has-disabled:opacity-60">
            <input
              type="checkbox"
              checked={checked}
              disabled={!checked && settings.analyzers.length >= MAX_MESHCORE_OBSERVER_ANALYZERS}
              aria-describedby={describedBy}
              onChange={() => {
                save({
                  analyzers: checked
                    ? settings.analyzers.filter((id) => id !== analyzer.id)
                    : [...settings.analyzers, analyzer.id],
                });
              }}
              className={CHECKBOX_CLASS}
            />
            {analyzerName(analyzer)}
          </label>
          {status ? <span className="text-muted text-xs">{statusText(status)}</span> : null}
        </div>
        {showColoradoIataWarning ? (
          <ColoradoMeshIataWarning
            id={coloradoWarningId}
            topicPrefix={settings.topicPrefix}
            onApplyTopicPrefix={(topicPrefix) => {
              save({ topicPrefix });
            }}
            className="pl-6"
          />
        ) : null}
        {failure ? (
          <p id={failureId} className="pl-6 text-xs text-orange-400">
            {failureText(failure)}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div
      data-setting-anchor="connection.mqtt.meshcoreObserver"
      className="border-ink-800 space-y-3 border-t pt-3"
    >
      <Switch
        label={t('connectionPanel.meshcoreObserver.title')}
        description={t('connectionPanel.meshcoreObserver.shares')}
        checked={settings.enabled}
        onChange={(enabled) => {
          save({
            enabled,
            ...(enabled && !settings.topicPrefix
              ? { topicPrefix: areaFromChat(chatTopicPrefix) }
              : {}),
          });
        }}
      />
      {saveFailed ? (
        <p role="alert" className="text-xs text-orange-400">
          {t('connectionPanel.meshcoreFeeds.saveFailed')}
        </p>
      ) : null}
      {settings.enabled ? (
        <>
          <div className="space-y-1">
            <span id={`${idBase}-area`} className="text-muted text-xs">
              {t('connectionPanel.iataPicklist.label')}
            </span>
            <MeshcoreMqttIataSelect
              id={`${idBase}-area-select`}
              labelledById={`${idBase}-area`}
              topicPrefix={settings.topicPrefix}
              onSelectTopicPrefix={(topicPrefix) => {
                save({ topicPrefix });
              }}
            />
          </div>
          <div
            role="group"
            aria-labelledby={`${idBase}-analyzers`}
            aria-describedby={`${idBase}-help`}
            className="space-y-1"
          >
            <p id={`${idBase}-analyzers`} className="text-ink-200 text-xs">
              {t('connectionPanel.meshcoreObserver.analyzers')}
            </p>
            <p id={`${idBase}-help`} className="text-muted text-xs">
              {t('connectionPanel.meshcoreObserver.help', { max: MAX_MESHCORE_OBSERVER_ANALYZERS })}
            </p>
            {MESHCORE_OBSERVER_ANALYZERS.map(renderAnalyzer)}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-ink-200 text-xs">
              <p role="status">{phaseText()}</p>
              {live && anyConnected ? (
                <p className="text-muted">
                  {live.lastPacketAt === null
                    ? t('connectionPanel.meshcoreObserver.noPackets')
                    : t('connectionPanel.meshcoreObserver.packets', {
                        packets: live.packetsShared.toLocaleString(i18n.language),
                        when: formatRelativeOrIsoDate(live.lastPacketAt, t),
                      })}
                </p>
              ) : null}
            </div>
            {canRetry ? (
              <Button
                size="sm"
                onClick={() => {
                  void reconcileMeshcoreObserver({ retryErrors: true, retryBackoff: true });
                }}
              >
                {t('common.retry')}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
