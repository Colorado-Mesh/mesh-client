import { DomEvent } from 'leaflet';
import { CarFront } from 'lucide-react-motion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { logCaughtDebug } from '@/renderer/lib/caughtErrorPolicy';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import { useMapToolStore } from '@/renderer/stores/mapToolStore';
import { useWardriveStore } from '@/renderer/stores/wardriveStore';
import type { WardriveSessionSummary } from '@/shared/hobbyistGapsContracts';
import type { MeshProtocol } from '@/shared/meshProtocol';
import type { WardriveExportFormat } from '@/shared/wardriveTypes';

import { WardriveSourceChart } from '../charts/WardriveSourceChart';
import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';
import { MapLeftToolSlot } from './MapLeftToolRail';
import { WardriveTrackLayer } from './WardriveTrackLayer';

async function refreshSessions(): Promise<WardriveSessionSummary[]> {
  return window.electronAPI.wardrive.list();
}

async function refreshTrack(sessionId: string): Promise<void> {
  const { points } = await window.electronAPI.wardrive.getTrack(sessionId);
  // The selection can change while the request is in flight; drop a stale response rather
  // than painting a track the user is no longer looking at.
  const { previewSessionId, activeSession } = useWardriveStore.getState();
  const selectedId = previewSessionId ?? activeSession?.id ?? null;
  if (selectedId !== sessionId) return;
  useWardriveStore.getState().setTrackPoints(points);
}

async function safeRefreshTrack(sessionId: string): Promise<void> {
  try {
    await refreshTrack(sessionId);
  } catch (e: unknown) {
    logCaughtDebug('[WardriveMapControls] refreshTrack', e);
  }
}

/** Map tool: start/stop wardrive sessions and preview the GPS track layer. */
export function WardriveMapControls({
  identityId,
  protocol = 'meshtastic',
}: {
  identityId: string | null;
  /** Active map protocol. RF vs MQTT is shown when the protocol has an MQTT connection panel. */
  protocol?: MeshProtocol;
}): React.JSX.Element {
  const { t } = useTranslation();
  const capabilities = useRadioProvider(protocol);
  const controlRef = useRef<HTMLDivElement>(null);
  const panelOpen = useMapToolStore((s) => s.wardrivePanelOpen);
  const setPanelOpen = useMapToolStore((s) => s.setWardrivePanelOpen);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const activeSession = useWardriveStore((s) => s.activeSession);
  const sessions = useWardriveStore((s) => s.sessions);
  const previewSessionId = useWardriveStore((s) => s.previewSessionId);
  const setActiveSession = useWardriveStore((s) => s.setActiveSession);
  const setSessions = useWardriveStore((s) => s.setSessions);
  const setPreviewSessionId = useWardriveStore((s) => s.setPreviewSessionId);
  const showTrack = useWardriveStore((s) => s.showTrack);
  const setShowTrack = useWardriveStore((s) => s.setShowTrack);

  const loadSessions = useCallback(async () => {
    try {
      const list = await refreshSessions();
      setSessions(list);
      const active = await window.electronAPI.wardrive.getActive();
      setActiveSession(active);
      const trackId = previewSessionId ?? active?.id;
      if (trackId) await refreshTrack(trackId);
    } catch (e: unknown) {
      logCaughtDebug('[WardriveMapControls] loadSessions', e);
    }
  }, [previewSessionId, setActiveSession, setSessions]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    const el = controlRef.current;
    if (!el) return;
    DomEvent.disableClickPropagation(el);
    DomEvent.disableScrollPropagation(el);
    return () => {
      DomEvent.off(el);
    };
  }, []);

  useEffect(() => {
    // A selected *past* session owns the track layer; keep the live track from overwriting it.
    // Previewing the active recording must not stop its own live refresh.
    if (!activeSession?.id) return;
    if (previewSessionId && previewSessionId !== activeSession.id) return;
    const id = window.setInterval(() => {
      void safeRefreshTrack(activeSession.id);
    }, 8_000);
    return () => {
      window.clearInterval(id);
    };
  }, [activeSession?.id, previewSessionId]);

  const startSession = async () => {
    if (!identityId) return;
    setBusy(true);
    try {
      const session = await window.electronAPI.wardrive.start({
        identityId,
        label: label.trim() || undefined,
      });
      setActiveSession(session);
      // A new recording becomes the live track; drop any past-session preview.
      setPreviewSessionId(null);
      setLabel('');
      await loadSessions();
      await safeRefreshTrack(session.id);
    } catch (e: unknown) {
      logCaughtDebug('[WardriveMapControls] startSession', e);
    } finally {
      setBusy(false);
    }
  };

  const stopSession = async () => {
    setBusy(true);
    try {
      const session = await window.electronAPI.wardrive.stop();
      setActiveSession(session);
      await loadSessions();
    } catch (e: unknown) {
      logCaughtDebug('[WardriveMapControls] stopSession', e);
    } finally {
      setBusy(false);
    }
  };

  const exportSession = async (sessionId: string, format: WardriveExportFormat) => {
    try {
      await window.electronAPI.wardrive.export(sessionId, format);
    } catch (e: unknown) {
      logCaughtDebug('[WardriveMapControls] exportSession', e);
    }
  };

  const previewSession = async (sessionId: string) => {
    setPreviewSessionId(sessionId);
    await safeRefreshTrack(sessionId);
  };

  return (
    <>
      <MapLeftToolSlot
        chrome={
          <div ref={controlRef} className="flex flex-col items-start gap-1">
            <button
              type="button"
              aria-pressed={panelOpen}
              aria-label={t(panelOpen ? 'wardrive.stopToolAria' : 'wardrive.startToolAria')}
              title={t(panelOpen ? 'wardrive.stopToolAria' : 'wardrive.startToolAria')}
              className={MAP_CONTROL_CLASS}
              onClick={(e) => {
                e.stopPropagation();
                setPanelOpen(!panelOpen);
              }}
            >
              <CarFront aria-hidden className="h-3.5 w-3.5" />
              {t('wardrive.button')}
            </button>
            {panelOpen ? (
              <div
                className={`${MAP_OVERLAY_PANEL_CLASS} w-72 text-xs`}
                role="region"
                aria-label={t('wardrive.panelAria')}
              >
                {activeSession ? (
                  <p className="text-bright-green font-medium">
                    {t('wardrive.recording', { label: activeSession.label })}
                  </p>
                ) : (
                  <p className="text-ink-300">{t('wardrive.hint')}</p>
                )}
                {!activeSession ? (
                  <>
                    <label className="text-ink-300 mt-2 flex flex-col gap-0.5">
                      <span>{t('wardrive.sessionLabel')}</span>
                      <input
                        type="text"
                        className="bg-ink-900 border-ink-600 rounded-control border px-2 py-1"
                        aria-label={t('wardrive.sessionLabelAria')}
                        value={label}
                        onChange={(e) => {
                          setLabel(e.target.value);
                        }}
                        maxLength={120}
                      />
                    </label>
                    <button
                      type="button"
                      className="bg-brand-green text-app-bg rounded-control mt-2 w-full px-2 py-1 font-medium"
                      disabled={busy || !identityId}
                      aria-label={t('wardrive.startAria')}
                      onClick={() => void startSession()}
                    >
                      {t('wardrive.start')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="rounded-control mt-2 w-full bg-red-700 px-2 py-1 text-white"
                    disabled={busy}
                    aria-label={t('wardrive.stopAria')}
                    onClick={() => void stopSession()}
                  >
                    {t('wardrive.stop')}
                  </button>
                )}
                <label className="text-ink-300 mt-3 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={showTrack}
                    onChange={(e) => {
                      setShowTrack(e.target.checked);
                    }}
                    aria-label={t('wardrive.showTrackAria')}
                  />
                  <span>{t('wardrive.showTrack')}</span>
                </label>
                <ul
                  className="mt-3 max-h-40 space-y-1 overflow-y-auto"
                  aria-label={t('wardrive.listAria')}
                >
                  {sessions.length === 0 ? (
                    <li className="text-ink-400">{t('wardrive.empty')}</li>
                  ) : (
                    sessions.map((session) => (
                      <li
                        key={session.id}
                        className="border-ink-700/60 flex flex-wrap items-center justify-between gap-1 border-b pb-1"
                      >
                        <button
                          type="button"
                          className="text-ink-200 hover:text-bright-green text-left"
                          aria-label={t('wardrive.previewAria', { label: session.label })}
                          onClick={() => void previewSession(session.id)}
                        >
                          {session.label}
                        </button>
                        <span className="text-ink-400 text-2xs">
                          {t('wardrive.stats', {
                            packets: session.packetCount,
                            nodes: session.nodeCount,
                          })}
                        </span>
                        {session.endedAt != null ? (
                          <button
                            type="button"
                            className="text-brand-green text-2xs underline"
                            aria-label={t('wardrive.exportAria', { label: session.label })}
                            onClick={() => void exportSession(session.id, 'zip')}
                          >
                            {t('wardrive.export')}
                          </button>
                        ) : null}
                      </li>
                    ))
                  )}
                </ul>
                {capabilities.hasMqttConnectionPanel ? (
                  <WardriveSourceChart sessions={sessions} />
                ) : null}
              </div>
            ) : null}
          </div>
        }
      />
      <WardriveTrackLayer />
    </>
  );
}
