import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
  MAX_MESHTASTIC_MQTT_FEEDS,
} from '@/shared/meshtasticMqttConnections';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import { MESH_PROFILE_MQTT_REBOUND_EVENT } from '../lib/meshProfiles/meshProfileMqtt';
import {
  connectMeshtasticMqttFeed,
  disconnectMeshtasticMqttFeed,
} from '../lib/meshtasticMqttFeedConnect';
import {
  getMeshtasticMqttFeedPreset,
  isLiamBrokerSettings,
  type MeshtasticMqttFeedPreset,
} from '../lib/meshtasticMqttFeedPresets';
import {
  canEnableMeshtasticMqttFeed,
  createMeshtasticMqttFeed,
  deleteMeshtasticMqttFeed,
  loadMeshtasticMqttFeeds,
  MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH,
  meshtasticFeedDuplicatesPrimary,
  meshtasticFeedOverrideWarning,
  type MeshtasticMqttFeed,
  persistMeshtasticMqttFeeds,
  updateMeshtasticMqttFeed,
} from '../lib/meshtasticMqttFeeds';
import { meshtasticMqttErrorUserHint } from '../lib/meshtasticMqttTlsMigration';
import type { MQTTSettings, MQTTStatus } from '../lib/types';
import { useMeshtasticMqttFeedStatusStore } from '../stores/meshtasticMqttFeedStatusStore';
import { MqttNetworkPresetSelect } from './MqttNetworkPresetSelect';
import { Button } from './ui/Button';
import { CHECKBOX_CLASS, INPUT_CLASS } from './ui/formClasses';

function statusDotClass(status: MQTTStatus): string {
  switch (status) {
    case 'connected':
      return 'bg-green-500';
    case 'connecting':
      return 'bg-orange-400';
    case 'error':
      return 'bg-red-500';
    default:
      return 'bg-ink-600';
  }
}

/** Topic a feed publishes under (encrypted envelope), for the row summary line. */
function feedTopicSummary(settings: MQTTSettings): string {
  const prefix = settings.topicPrefix.endsWith('/')
    ? settings.topicPrefix
    : `${settings.topicPrefix}/`;
  return `${prefix}2/e/…`;
}

export interface MeshtasticMqttFeedsSectionProps {
  /** Primary broker; feeds pointing at it would double-publish, so the row warns. */
  primarySettings: Pick<MQTTSettings, 'server' | 'port'>;
}

/**
 * Publish-only extra Meshtastic brokers (e.g. Liam's map). Meshtastic-specific by design: the
 * primary broker stays in the main MQTT settings and MeshCore keeps its own analyzer-feed list.
 */
export function MeshtasticMqttFeedsSection({ primarySettings }: MeshtasticMqttFeedsSectionProps) {
  const { t } = useTranslation();
  const [feeds, setFeeds] = useState<MeshtasticMqttFeed[]>(() => loadMeshtasticMqttFeeds());
  const feedsRef = useRef(feeds);
  useEffect(() => {
    feedsRef.current = feeds;
  }, [feeds]);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const statuses = useMeshtasticMqttFeedStatusStore((s) => s.statuses);
  const hydratedRef = useRef(false);
  const suppressPersistRef = useRef(false);
  const attemptRef = useRef<Record<string, number>>({});

  useEffect(() => {
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      return;
    }
    if (suppressPersistRef.current) {
      suppressPersistRef.current = false;
      return;
    }
    void persistMeshtasticMqttFeeds(feeds).catch((e: unknown) => {
      setError(t('connectionPanel.mqttFeeds.saveFailed'));
      console.debug('[MeshtasticMqttFeedsSection] persist failed ' + errLikeToLogString(e));
    });
  }, [feeds, t]);

  // Profile switch rewrites storage; reload without writing it straight back.
  useEffect(() => {
    const onRebound = () => {
      suppressPersistRef.current = true;
      setFeeds(loadMeshtasticMqttFeeds());
      setEditingId(null);
      setError(null);
      setDirty({});
    };
    window.addEventListener(MESH_PROFILE_MQTT_REBOUND_EVENT, onRebound);
    return () => {
      window.removeEventListener(MESH_PROFILE_MQTT_REBOUND_EVENT, onRebound);
    };
  }, []);

  const feedLabel = useCallback(
    (feed: MeshtasticMqttFeed): string =>
      feed.name.trim() || t('connectionPanel.mqttFeeds.unnamedFeed'),
    [t],
  );

  // Feed broker errors surface here, never on the primary MQTT card.
  useEffect(() => {
    return window.electronAPI.mqtt.onError(({ error: message, protocol, connectionId }) => {
      if (protocol !== 'meshtastic' || !connectionId) return;
      const feed = feedsRef.current.find((current) => current.id === connectionId);
      if (!feed) return;
      setDirty((prev) => ({ ...prev, [connectionId]: true }));
      setError(
        t('connectionPanel.mqttFeeds.brokerError', {
          name: feedLabel(feed),
          reason: meshtasticMqttErrorUserHint(message, t),
        }),
      );
    });
  }, [t, feedLabel]);

  const statusLabel = (status: MQTTStatus): string => {
    switch (status) {
      case 'connected':
        return t('connectionPanel.mqttFeeds.statusConnected');
      case 'connecting':
        return t('connectionPanel.mqttFeeds.statusConnecting');
      case 'error':
        return t('connectionPanel.mqttFeeds.statusError');
      default:
        return t('connectionPanel.mqttFeeds.statusDisconnected');
    }
  };

  const markDirty = (id: string) => {
    if ((statuses[id] ?? 'disconnected') === 'connected') {
      setDirty((prev) => ({ ...prev, [id]: true }));
    }
  };

  const patchFeed = (
    id: string,
    patch: Parameters<typeof updateMeshtasticMqttFeed>[2],
    options?: { affectsConnection?: boolean },
  ) => {
    setFeeds((prev) => updateMeshtasticMqttFeed(prev, id, patch));
    if (options?.affectsConnection !== false) markDirty(id);
  };

  const patchSettings = (feed: MeshtasticMqttFeed, patch: Partial<MQTTSettings>) => {
    patchFeed(feed.id, { settings: { ...feed.settings, ...patch }, preset: 'custom' });
  };

  const disconnectFeed = (id: string) => {
    attemptRef.current[id] = -1;
    setDirty((prev) => ({ ...prev, [id]: false }));
    disconnectMeshtasticMqttFeed(id).catch((e: unknown) => {
      console.warn(
        'mcL1580 [MeshtasticMqttFeedsSection] disconnect failed ' + errLikeToLogString(e),
      );
    });
  };

  const connectFeedNow = (feed: MeshtasticMqttFeed) => {
    setError(null);
    setDirty((prev) => ({ ...prev, [feed.id]: false }));
    const attempt = (attemptRef.current[feed.id] ?? 0) + 1;
    attemptRef.current[feed.id] = attempt;
    connectMeshtasticMqttFeed(feed, {
      isStillCurrent: () =>
        attemptRef.current[feed.id] === attempt &&
        feedsRef.current.some((current) => current.id === feed.id),
    }).catch((e: unknown) => {
      if (attemptRef.current[feed.id] !== attempt) return;
      setError(
        t('connectionPanel.mqttFeeds.connectFailed', {
          name: feedLabel(feed),
          reason: e instanceof Error ? e.message : String(e),
        }),
      );
    });
  };

  const setFeedEnabled = (feed: MeshtasticMqttFeed, enabled: boolean) => {
    setError(null);
    if (enabled && !canEnableMeshtasticMqttFeed(feedsRef.current)) {
      setError(
        t('connectionPanel.mqttFeeds.enabledLimit', { max: MAX_MESHTASTIC_MQTT_ENABLED_FEEDS }),
      );
      return;
    }
    const candidate = { ...feed, enabled };
    const warning = enabled
      ? meshtasticFeedDuplicatesPrimary(primarySettings, candidate)
        ? t('connectionPanel.mqttFeeds.duplicatesPrimaryWarning')
        : meshtasticFeedOverrideWarning(feedsRef.current, candidate)
          ? t('connectionPanel.mqttFeeds.duplicateWarning')
          : null
      : null;
    patchFeed(feed.id, { enabled }, { affectsConnection: false });
    if (enabled) connectFeedNow(candidate);
    else disconnectFeed(feed.id);
    // Set after connect clears errors so the advisory survives a successful start.
    if (warning) setError(warning);
  };

  const addFeed = () => {
    setError(null);
    if (feedsRef.current.length >= MAX_MESHTASTIC_MQTT_FEEDS) {
      setError(t('connectionPanel.mqttFeeds.savedLimit', { max: MAX_MESHTASTIC_MQTT_FEEDS }));
      return;
    }
    const preset = getMeshtasticMqttFeedPreset('liam');
    const feed = createMeshtasticMqttFeed({
      name: t('connectionPanel.mqttFeeds.presetLiamName'),
      preset: 'liam',
      settings: preset.settings,
      publishJsonMirror: preset.publishJsonMirror,
    });
    if (!feed) return;
    setFeeds((prev) => [...prev, feed]);
    setEditingId(feed.id);
  };

  const deleteFeed = (feed: MeshtasticMqttFeed) => {
    disconnectFeed(feed.id);
    setFeeds((prev) => deleteMeshtasticMqttFeed(prev, feed.id));
    if (editingId === feed.id) setEditingId(null);
  };

  const applyPreset = (feed: MeshtasticMqttFeed, preset: MeshtasticMqttFeedPreset) => {
    const def = getMeshtasticMqttFeedPreset(preset);
    patchFeed(feed.id, {
      preset,
      // Keep credentials already typed for a custom broker when switching to Custom.
      settings: preset === 'custom' ? feed.settings : def.settings,
      publishJsonMirror: def.publishJsonMirror,
    });
  };

  const presetOptions = [
    { value: 'liam', label: t('connectionPanel.mqttFeeds.presetLiam') },
    { value: 'official', label: t('connectionPanel.mqttFeeds.presetOfficial') },
    { value: 'custom', label: t('connectionPanel.mqttFeeds.presetCustom') },
  ];

  const renderEditor = (feed: MeshtasticMqttFeed) => {
    const idBase = `mt-feed-${feed.id}`;
    return (
      <div
        className="border-ink-700 bg-ink-950/40 space-y-3 rounded border p-3"
        data-testid={`meshtastic-feed-editor-${feed.id}`}
      >
        <div className="space-y-1">
          <label htmlFor={`${idBase}-name`} className="text-muted text-xs">
            {t('connectionPanel.mqttFeeds.nameLabel')}
          </label>
          <input
            id={`${idBase}-name`}
            type="text"
            value={feed.name}
            maxLength={MESHTASTIC_MQTT_FEED_NAME_MAX_LENGTH}
            onChange={(e) => {
              patchFeed(feed.id, { name: e.target.value }, { affectsConnection: false });
            }}
            onBlur={(e) => {
              patchFeed(
                feed.id,
                { name: e.currentTarget.value.trim() },
                { affectsConnection: false },
              );
            }}
            className={INPUT_CLASS}
          />
        </div>
        <div className="space-y-1">
          <p id={`${idBase}-preset-label`} className="text-muted text-xs">
            {t('connectionPanel.networkPreset')}
          </p>
          <MqttNetworkPresetSelect
            id={`${idBase}-preset`}
            labelledById={`${idBase}-preset-label`}
            value={feed.preset}
            options={presetOptions}
            onSelect={(value) => {
              applyPreset(feed, value as MeshtasticMqttFeedPreset);
            }}
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_6rem]">
          <div className="space-y-1">
            <label htmlFor={`${idBase}-server`} className="text-muted text-xs">
              {t('connectionPanel.server')}
            </label>
            <input
              id={`${idBase}-server`}
              type="text"
              value={feed.settings.server}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                patchSettings(feed, { server: e.target.value });
              }}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idBase}-port`} className="text-muted text-xs">
              {t('connectionPanel.mqttFeeds.portLabel')}
            </label>
            <input
              id={`${idBase}-port`}
              type="number"
              min={1}
              max={65535}
              value={feed.settings.port}
              onChange={(e) => {
                const port = Number.parseInt(e.target.value, 10);
                if (Number.isInteger(port)) patchSettings(feed, { port });
              }}
              className={INPUT_CLASS}
            />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${idBase}-username`} className="text-muted text-xs">
              {t('connectionPanel.username')}
            </label>
            <input
              id={`${idBase}-username`}
              type="text"
              value={feed.settings.username ?? ''}
              autoComplete="off"
              onChange={(e) => {
                patchSettings(feed, { username: e.target.value });
              }}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${idBase}-password`} className="text-muted text-xs">
              {t('connectionPanel.password')}
            </label>
            <input
              id={`${idBase}-password`}
              type="password"
              value={feed.settings.password}
              autoComplete="off"
              onChange={(e) => {
                patchSettings(feed, { password: e.target.value });
              }}
              className={INPUT_CLASS}
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${idBase}-topic`} className="text-muted text-xs">
            {t('connectionPanel.topicPrefix')}
          </label>
          <input
            id={`${idBase}-topic`}
            type="text"
            value={feed.settings.topicPrefix}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              patchSettings(feed, { topicPrefix: e.target.value });
            }}
            className={INPUT_CLASS}
          />
        </div>
        <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={feed.settings.tlsEnabled === true}
            onChange={(e) => {
              patchSettings(feed, { tlsEnabled: e.target.checked });
            }}
            className={CHECKBOX_CLASS}
          />
          {t('connectionPanel.mqttFeeds.tlsLabel')}
        </label>
        <div className="space-y-1">
          <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={feed.publishJsonMirror}
              onChange={(e) => {
                patchFeed(feed.id, { publishJsonMirror: e.target.checked });
              }}
              className={CHECKBOX_CLASS}
            />
            {t('connectionPanel.mqttFeeds.jsonMirrorLabel')}
          </label>
          <p className="text-muted text-2xs">{t('connectionPanel.mqttFeeds.jsonMirrorHint')}</p>
        </div>
        {isLiamBrokerSettings(feed.settings) ? (
          <p className="text-muted text-xs">{t('connectionPanel.mqttFeeds.liamHint')}</p>
        ) : null}
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => {
              setEditingId(null);
            }}
          >
            {t('connectionPanel.mqttFeeds.done')}
          </Button>
        </div>
      </div>
    );
  };

  const renderRow = (feed: MeshtasticMqttFeed) => {
    const name = feedLabel(feed);
    const status = statuses[feed.id] ?? 'disconnected';
    const isDirty = dirty[feed.id];
    return (
      <li key={feed.id} className="space-y-1.5">
        <div className="border-ink-700 bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5">
          <span className="flex min-w-0 flex-1 items-start gap-2">
            <span
              aria-hidden
              className={`mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full ${statusDotClass(status)}`}
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`truncate ${status === 'disconnected' ? 'text-muted' : 'text-ink-200'}`}
                >
                  {name}
                </span>
                <span className="border-ink-600 text-muted rounded-badge text-2xs border px-1.5">
                  {t('connectionPanel.mqttFeeds.roleFeed')}
                </span>
                <span className="text-muted text-2xs">{statusLabel(status)}</span>
              </span>
              <span className="text-muted text-2xs mt-0.5 block truncate">
                {feed.settings.server}:{feed.settings.port} · {feedTopicSummary(feed.settings)}
              </span>
            </span>
          </span>
          <span className="flex flex-wrap items-center gap-3">
            {status === 'connecting' ? (
              <button
                type="button"
                className="text-xs text-orange-400 hover:underline"
                aria-label={t('connectionPanel.mqttFeeds.cancelAria', { name })}
                onClick={() => {
                  disconnectFeed(feed.id);
                }}
              >
                {t('common.cancel')}
              </button>
            ) : status === 'connected' ? (
              <>
                {isDirty ? (
                  <button
                    type="button"
                    className="text-xs text-sky-400 hover:underline"
                    aria-label={t('connectionPanel.mqttFeeds.reconnectAria', { name })}
                    onClick={() => {
                      connectFeedNow(feed);
                    }}
                  >
                    {t('connectionPanel.mqttFeeds.reconnect')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="text-xs text-orange-400 hover:underline"
                  aria-label={t('connectionPanel.mqttFeeds.disconnectAria', { name })}
                  onClick={() => {
                    disconnectFeed(feed.id);
                  }}
                >
                  {t('connectionPanel.mqttFeeds.disconnect')}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="text-xs text-green-400 hover:underline"
                aria-label={t('connectionPanel.mqttFeeds.connectAria', { name })}
                onClick={() => {
                  connectFeedNow(feed);
                }}
              >
                {t('connectionPanel.mqttFeeds.connect')}
              </button>
            )}
            <button
              type="button"
              className="text-xs text-sky-400 hover:underline"
              aria-label={t('connectionPanel.mqttFeeds.editAria', { name })}
              aria-expanded={editingId === feed.id}
              onClick={() => {
                setEditingId((current) => (current === feed.id ? null : feed.id));
              }}
            >
              {t('connectionPanel.mqttFeeds.edit')}
            </button>
            <label className="text-ink-300 flex cursor-pointer items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={feed.enabled}
                aria-label={t('connectionPanel.mqttFeeds.enabledAria', { name })}
                onChange={(e) => {
                  setFeedEnabled(feed, e.target.checked);
                }}
                className={CHECKBOX_CLASS}
              />
              {t('connectionPanel.mqttFeeds.autoConnect')}
            </label>
            <button
              type="button"
              className="text-xs text-red-400 hover:underline"
              aria-label={t('connectionPanel.mqttFeeds.deleteAria', { name })}
              onClick={() => {
                deleteFeed(feed);
              }}
            >
              {t('common.delete')}
            </button>
          </span>
        </div>
        {editingId === feed.id ? renderEditor(feed) : null}
      </li>
    );
  };

  return (
    <div data-setting-anchor="connection.mqtt.meshtasticFeeds" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id="conn-meshtastic-feeds" className="text-muted text-xs">
          {t('connectionPanel.mqttFeeds.title')}
        </p>
        <Button size="sm" aria-label={t('connectionPanel.mqttFeeds.addAria')} onClick={addFeed}>
          {t('connectionPanel.mqttFeeds.add')}
        </Button>
      </div>
      {error ? (
        <p role="status" className="text-xs text-orange-400">
          {error}
        </p>
      ) : null}
      {feeds.length > 0 ? (
        <ul className="space-y-1.5" aria-labelledby="conn-meshtastic-feeds">
          {feeds.map((feed) => renderRow(feed))}
        </ul>
      ) : null}
      <p className="text-muted text-xs">
        {t('connectionPanel.mqttFeeds.help', {
          maxSaved: MAX_MESHTASTIC_MQTT_FEEDS,
          maxEnabled: MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
        })}
      </p>
    </div>
  );
}
