import { ArrowDownToLine, Pin } from 'lucide-react-motion';
import {
  type ComponentType,
  lazy,
  type LazyExoticComponent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import type { SatellitePanelInit, SatellitePanelKind } from '@/shared/satellitePanel';
import { satellitePanelKind, satellitePanelProtocol } from '@/shared/satellitePanel';

import { IconButton } from '../ui/Button';

export interface SatelliteHostProps {
  snapshot: unknown;
  command: (type: string, payload?: unknown) => void;
  /** Keep-on-top and return — rendered inside the panel's own toolbar. */
  windowActions: ReactNode;
}

const HOSTS: Record<SatellitePanelKind, LazyExoticComponent<ComponentType<SatelliteHostProps>>> = {
  mapOverview: lazy(() =>
    import('./hosts/SatelliteMapOverviewHost').then((mod) => ({
      default: mod.SatelliteMapOverviewHost,
    })),
  ),
  mapRadar: lazy(() =>
    import('./hosts/SatelliteMapRadarHost').then((mod) => ({ default: mod.SatelliteMapRadarHost })),
  ),
  reticulumMap: lazy(() =>
    import('./hosts/SatelliteReticulumMapHost').then((mod) => ({
      default: mod.SatelliteReticulumMapHost,
    })),
  ),
  chat: lazy(() =>
    import('./hosts/SatelliteChatHost').then((mod) => ({ default: mod.SatelliteChatHost })),
  ),
  rooms: lazy(() =>
    import('./hosts/SatelliteRoomsHost').then((mod) => ({ default: mod.SatelliteRoomsHost })),
  ),
  rrc: lazy(() =>
    import('./hosts/SatelliteRrcHost').then((mod) => ({ default: mod.SatelliteRrcHost })),
  ),
  nomad: lazy(() =>
    import('./hosts/SatelliteNomadHost').then((mod) => ({ default: mod.SatelliteNomadHost })),
  ),
};

/** One popped-out panel. Snapshots arrive from the main window; actions go back as commands. */
export function SatellitePanelWindow() {
  const { t } = useTranslation();
  const api = window.electronAPI.satellitePanel;
  const [init, setInit] = useState<SatellitePanelInit | null | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<unknown>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);

  useEffect(() => {
    let ready = false;
    let pending: unknown[] = [];
    let cancelled = false;
    const stopSnapshots = api.onSnapshot((value) => {
      if (!ready) {
        pending.push(value);
        return;
      }
      setSnapshot(value);
    });
    api
      .init()
      .then((value) => {
        if (cancelled) return;
        setInit(value);
        if (!value) return;
        ready = true;
        setAlwaysOnTop(value.alwaysOnTop);
        const queued = pending;
        pending = [];
        if (queued.length > 0) setSnapshot(queued[queued.length - 1]);
      })
      .catch((cause: unknown) => {
        console.error(
          'mcL1627 [satellite-panel] window init failed',
          cause instanceof Error ? cause.message : String(cause),
        );
        if (!cancelled) setInit(null);
      });
    return () => {
      cancelled = true;
      stopSnapshots();
    };
  }, [api]);

  const kind = init ? satellitePanelKind(init.slot) : null;
  const protocol = init ? satellitePanelProtocol(init.slot) : null;
  const title = kind
    ? t(`satellitePanel.titles.${kind}`, {
        protocol: protocol ? t(`satellitePanel.protocols.${protocol}`) : '',
      })
    : null;
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  const command = useCallback(
    (type: string, payload?: unknown) => {
      api.command(payload === undefined ? { type } : { type, payload });
    },
    [api],
  );
  const toggleAlwaysOnTop = useCallback(() => {
    api.setAlwaysOnTop(!alwaysOnTop).then(setAlwaysOnTop, (cause: unknown) => {
      console.warn(
        'mcL1629 [satellite-panel] keep on top failed',
        cause instanceof Error ? cause.message : String(cause),
      );
    });
  }, [api, alwaysOnTop]);
  const returnToMainWindow = useCallback(() => {
    api.dock().catch((cause: unknown) => {
      console.warn(
        'mcL1630 [satellite-panel] return to main window failed',
        cause instanceof Error ? cause.message : String(cause),
      );
    });
  }, [api]);

  const windowActions = useMemo(
    () => (
      <>
        <IconButton
          size="sm"
          aria-label={t('satellitePanel.keepOnTop')}
          aria-pressed={alwaysOnTop}
          active={alwaysOnTop ? 'brand' : false}
          onClick={toggleAlwaysOnTop}
          icon={<Pin aria-hidden className="h-3.5 w-3.5" />}
        />
        <IconButton
          size="sm"
          aria-label={t('satellitePanel.return')}
          onClick={returnToMainWindow}
          icon={<ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />}
        />
      </>
    ),
    [alwaysOnTop, returnToMainWindow, t, toggleAlwaysOnTop],
  );

  if (init === null) {
    return (
      <main className="bg-app-bg text-muted flex h-dvh items-center justify-center p-5 text-sm">
        <p>{t('satellitePanel.unavailable')}</p>
      </main>
    );
  }
  if (!init || !kind) return <main className="bg-app-bg h-dvh" aria-busy="true" />;
  const Host = HOSTS[kind];
  return (
    <main className="bg-app-bg text-ink-200 flex h-dvh min-h-0 flex-col">
      <h1 className="sr-only">{title}</h1>
      <div className="min-h-0 flex-1">
        <Suspense fallback={<div className="text-muted p-4 text-sm">{t('app.loadingApp')}</div>}>
          <Host snapshot={snapshot} command={command} windowActions={windowActions} />
        </Suspense>
      </div>
    </main>
  );
}
